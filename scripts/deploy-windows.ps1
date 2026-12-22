param(
    [switch]$MigrateDb,
    [switch]$RestartDesktop,
    [switch]$SkipPluginInstall,
    [switch]$SkipOrchestratorsInstall,
    [switch]$SkipSidecar,
    [switch]$SkipDesktopPanel,
    [switch]$DryRun,
    [switch]$Rollback,
    [string]$LegacyDebuggerDataDir = ""
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$PluginDir = Join-Path $RepoRoot "packages\plugin"
$DebuggerDir = Join-Path $RepoRoot "packages\debugger\debugger-service"
$DebuggerServer = Join-Path $DebuggerDir "server.ts"
$DebuggerDataDir = Join-Path $DebuggerDir "data"
$OrchestratorsRoot = Join-Path $RepoRoot "packages\orchestrators-backlog"
$OrchestratorsGui = Join-Path $OrchestratorsRoot "gui"
$DesktopPanelDir = Join-Path $RepoRoot "packages\desktop-panel"
$SqliteBackupScript = Join-Path $RepoRoot "packages\installer-core\bin\sqlite-backup.ts"
$ConfigDir = Join-Path $env:USERPROFILE ".config\opencode"
$InstalledPluginDir = Join-Path $ConfigDir "plugins\moore-automaton"
$InstalledOrchestratorsDir = Join-Path $ConfigDir "plugins\orchestrator-backlog"
$RuneDataDir = Join-Path $env:APPDATA "rune-opencode.stable"
$RunePluginsDir = Join-Path $RuneDataDir "plugins"
$StateDir = Join-Path $env:USERPROFILE ".local\share\opencode\moore-automaton"
$ProcessStatePath = Join-Path $StateDir "services.json"
$DbBackupDir = Join-Path $StateDir "backups\debugger-sqlite"
$DirBackupDir = Join-Path $StateDir "backups\plugins"
$SidecarEntry = Join-Path $InstalledPluginDir "main.ts"

function Resolve-BunPath {
    if ($env:LOCALAPPDATA) {
        $wingetRoot = Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Packages"
        if (Test-Path -LiteralPath $wingetRoot -PathType Container) {
            $pkgDirs = Get-ChildItem -LiteralPath $wingetRoot -Directory -Filter "Oven-sh.Bun*" -ErrorAction SilentlyContinue
            foreach ($dir in $pkgDirs) {
                $candidate = Get-ChildItem -LiteralPath $dir.FullName -Filter "bun.exe" -Recurse -File -ErrorAction SilentlyContinue | Select-Object -First 1
                if ($candidate) { return $candidate.FullName }
            }
        }
    }
    $cmd = Get-Command bun -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    return $null
}

$Bun = Resolve-BunPath

function Read-ServiceState {
    $state = @{}
    if (-not (Test-Path -LiteralPath $ProcessStatePath -PathType Leaf)) { return $state }
    try {
        $raw = Get-Content -LiteralPath $ProcessStatePath -Raw -ErrorAction Stop
        if (-not $raw) { return $state }
        $parsed = $raw | ConvertFrom-Json
        foreach ($prop in $parsed.PSObject.Properties) {
            $state[$prop.Name] = $prop.Value
        }
    } catch {
        return @{}
    }
    return $state
}

function Save-ServiceRecord {
    param([string]$Name, [int]$ProcessId)
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $ProcessId" -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $proc) { throw "Started process $ProcessId for $Name is not present in Win32_Process" }
    $state = Read-ServiceState
    $state[$Name] = @{
        pid = [int]$proc.ProcessId
        startTimeUtc = $proc.CreationDate.ToUniversalTime().ToString("o")
        commandLine = [string]$proc.CommandLine
        recordedAtUtc = (Get-Date).ToUniversalTime().ToString("o")
    }
    $json = $state | ConvertTo-Json -Depth 6
    Set-Content -LiteralPath $ProcessStatePath -Value $json -Encoding UTF8
}

function Get-TrackedServiceProcess {
    param([string]$Name, [string]$ExpectedScript)
    $state = Read-ServiceState
    $record = $state[$Name]
    if (-not $record) { return $null }
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $([int]$record.pid)" -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $proc) { return $null }
    $savedTicks = ([DateTime]::Parse([string]$record.startTimeUtc)).ToUniversalTime().Ticks
    $currentTicks = $proc.CreationDate.ToUniversalTime().Ticks
    if ([Math]::Abs($savedTicks - $currentTicks) -gt [TimeSpan]::TicksPerSecond) { return $null }
    $recordedCommand = ([string]$record.commandLine).Trim()
    $currentCommand = ([string]$proc.CommandLine).Trim()
    if ($recordedCommand -ne $currentCommand) { return $null }
    if ($ExpectedScript -and $currentCommand.IndexOf($ExpectedScript, [System.StringComparison]::OrdinalIgnoreCase) -lt 0) { return $null }
    return $proc
}

function Stop-TrackedService {
    param([string]$Name, [int]$Port, [string]$ExpectedScript)
    $tracked = Get-TrackedServiceProcess -Name $Name -ExpectedScript $ExpectedScript
    if ($tracked) {
        Write-Host "-- Stopping verified tracked $Name PID $($tracked.ProcessId)"
        Stop-Process -Id $tracked.ProcessId -Force -ErrorAction Stop
        $deadline = (Get-Date).AddSeconds(10)
        while ((Get-Date) -lt $deadline) {
            if (-not (Get-Process -Id $tracked.ProcessId -ErrorAction SilentlyContinue)) { break }
            Start-Sleep -Milliseconds 200
        }
    } else {
        Write-Host "-- No verified tracked $Name process to stop"
    }
    $listeners = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue
    if ($listeners) {
        foreach ($connection in $listeners) {
            $ownerPid = [int]$connection.OwningProcess
            $owner = Get-CimInstance Win32_Process -Filter "ProcessId = $ownerPid" -ErrorAction SilentlyContinue | Select-Object -First 1
            $ownerCommand = if ($owner) { [string]$owner.CommandLine } else { "<unknown>" }
            if ($owner -and $ExpectedScript -and $ownerCommand.IndexOf($ExpectedScript, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
                Write-Host "-- Stopping verified $Name listener PID $ownerPid on :$Port"
                Stop-Process -Id $ownerPid -Force -ErrorAction Stop
            } else {
                throw "Port $Port for $Name is held by unverified PID $ownerPid ($ownerCommand); refusing to kill blindly."
            }
        }
        Start-Sleep -Milliseconds 500
    }
}

function Format-ProcessArgument {
    param([string]$Value)
    if ($Value -notmatch '[\s"]') { return $Value }
    $escaped = $Value -replace '(\\*)"', '$1$1\"'
    $escaped = $escaped -replace '(\\+)$', '$1$1'
    return '"' + $escaped + '"'
}

function Start-TrackedService {
    param(
        [string]$Name,
        [string]$FilePath,
        [string[]]$Arguments,
        [string]$WorkingDirectory,
        [string]$OutLog,
        [string]$ErrLog,
        [string]$ExpectedScript
    )
    $argLine = ($Arguments | ForEach-Object { Format-ProcessArgument $_ }) -join " "
    Write-Host "-- Starting $($Name): $FilePath $argLine"
    $proc = Start-Process -FilePath $FilePath -ArgumentList $argLine -WorkingDirectory $WorkingDirectory -WindowStyle Hidden -PassThru -RedirectStandardOutput $OutLog -RedirectStandardError $ErrLog
    if (-not $proc -or -not $proc.Id) { throw "Failed to start $Name" }
    Start-Sleep -Milliseconds 200
    Save-ServiceRecord -Name $Name -ProcessId $proc.Id
    Write-Host "-- $Name PID $($proc.Id)"
    return $proc.Id
}

function Wait-HttpOk {
    param([string]$Url, [int]$TimeoutSeconds = 30, [string]$Label = "service")
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    $lastError = "no response"
    while ((Get-Date) -lt $deadline) {
        try {
            $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 3
            if ([int]$response.StatusCode -eq 200) { return $true }
            $lastError = "HTTP $([int]$response.StatusCode)"
        } catch {
            $lastError = $_.Exception.Message
        }
        Start-Sleep -Milliseconds 500
    }
    throw "Health probe failed for $Label ($Url): expected HTTP 200 within ${TimeoutSeconds}s; last error: $lastError"
}

function Get-Json200 {
    param([string]$Url, [int]$TimeoutSec = 10)
    $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec $TimeoutSec
    if ([int]$response.StatusCode -ne 200) {
        throw "GET $Url returned HTTP $([int]$response.StatusCode); expected 200"
    }
    return ($response.Content | ConvertFrom-Json)
}

function Invoke-SqliteVacuumBackup {
    param([string]$Source, [string]$Destination)
    if (-not (Test-Path -LiteralPath $Source -PathType Leaf)) { return $null }
    if (-not (Test-Path -LiteralPath $SqliteBackupScript -PathType Leaf)) {
        throw "SQLite backup helper missing: $SqliteBackupScript"
    }
    $destParent = Split-Path -Parent $Destination
    if (-not (Test-Path -LiteralPath $destParent)) {
        New-Item -ItemType Directory -Path $destParent -Force | Out-Null
    }
    $output = & $Bun $SqliteBackupScript --source $Source --destination $Destination 2>&1
    if ($LASTEXITCODE -ne 0) {
        throw "SQLite VACUUM INTO backup failed ($LASTEXITCODE): $output"
    }
    Write-Host "-- SQLite VACUUM INTO backup verified: $Destination"
    return $output
}

function Copy-DirectoryBackup {
    param([string]$Source, [string]$BackupRoot, [string]$Name)
    if (-not (Test-Path -LiteralPath $Source -PathType Container)) { return $null }
    if (-not (Test-Path -LiteralPath $BackupRoot)) {
        New-Item -ItemType Directory -Path $BackupRoot -Force | Out-Null
    }
    $stamp = (Get-Date).ToUniversalTime().ToString("yyyyMMdd-HHmmssfff")
    $dest = Join-Path $BackupRoot ("{0}-{1}" -f $Name, $stamp)
    New-Item -ItemType Directory -Path $dest -Force | Out-Null
    Copy-Item -Path (Join-Path $Source "*") -Destination $dest -Recurse -Force
    return $dest
}

function Get-LatestBackup {
    param([string]$BackupRoot, [string]$Name)
    if (-not (Test-Path -LiteralPath $BackupRoot -PathType Container)) { return $null }
    $items = Get-ChildItem -LiteralPath $BackupRoot -Directory -Filter ("{0}-*" -f $Name) -ErrorAction SilentlyContinue | Sort-Object LastWriteTimeUtc -Descending
    if ($items) { return ($items | Select-Object -First 1).FullName }
    return $null
}

function Install-DirectoryAtomic {
    param(
        [string]$Source,
        [string]$Destination,
        [string]$StageParent,
        [string]$BackupRoot,
        [string]$Name
    )
    if (-not (Test-Path -LiteralPath $Source -PathType Container)) { throw "Source directory missing: $Source" }
    $destParent = Split-Path -Parent $Destination
    if (-not (Test-Path -LiteralPath $destParent)) {
        New-Item -ItemType Directory -Path $destParent -Force | Out-Null
    }
    if (-not $StageParent) { $StageParent = $destParent }
    if (-not (Test-Path -LiteralPath $StageParent)) {
        New-Item -ItemType Directory -Path $StageParent -Force | Out-Null
    }
    $stamp = (Get-Date).ToUniversalTime().ToString("yyyyMMdd-HHmmssfff")
    $stage = Join-Path $StageParent (".{0}.stage-{1}-{2}" -f $Name, $PID, $stamp)
    $old = Join-Path $StageParent (".{0}.old-{1}-{2}" -f $Name, $PID, $stamp)
    try {
        New-Item -ItemType Directory -Path $stage -Force | Out-Null
        Copy-Item -Path (Join-Path $Source "*") -Destination $stage -Recurse -Force
        if (Test-Path -LiteralPath $Destination) {
            if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Recurse -Force }
            Move-Item -LiteralPath $Destination -Destination $old
        }
        try {
            Move-Item -LiteralPath $stage -Destination $Destination
        } catch {
            if ((Test-Path -LiteralPath $old) -and -not (Test-Path -LiteralPath $Destination)) {
                Move-Item -LiteralPath $old -Destination $Destination -ErrorAction SilentlyContinue
            }
            throw
        }
        if (Test-Path -LiteralPath $old) {
            if ($BackupRoot) {
                if (-not (Test-Path -LiteralPath $BackupRoot)) {
                    New-Item -ItemType Directory -Path $BackupRoot -Force | Out-Null
                }
                $backup = Join-Path $BackupRoot ("{0}-{1}" -f $Name, $stamp)
                New-Item -ItemType Directory -Path $backup -Force | Out-Null
                Copy-Item -Path (Join-Path $old "*") -Destination $backup -Recurse -Force
                Write-Host "-- Previous $Name saved for rollback: $backup"
            }
            Remove-Item -LiteralPath $old -Recurse -Force
        }
        Write-Host "-- Installed $Name atomically into $Destination"
    } catch {
        if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }
        throw
    }
}

function Restore-LatestDirectoryBackups {
    $targets = @(
        @{ Name = "moore-automaton-opencode"; Destination = $InstalledPluginDir; StageParent = $ConfigDir },
        @{ Name = "orchestrator-backlog-opencode"; Destination = $InstalledOrchestratorsDir; StageParent = $ConfigDir },
        @{ Name = "moore-automata-rune"; Destination = (Join-Path $RunePluginsDir "moore-automata"); StageParent = $RuneDataDir },
        @{ Name = "orchestrator-backlog-rune"; Destination = (Join-Path $RunePluginsDir "orchestrator-backlog"); StageParent = $RuneDataDir }
    )
    foreach ($target in $targets) {
        $backup = Get-LatestBackup -BackupRoot $DirBackupDir -Name $target.Name
        if ($backup) {
            Install-DirectoryAtomic -Source $backup -Destination $target.Destination -StageParent $target.StageParent -BackupRoot "" -Name $target.Name
            Write-Host "-- Restored $($target.Name) from $backup"
        }
    }
}

function Start-ServicesAfterRestore {
    if (-not $Bun) { throw "bun not found; cannot restart services" }
    if (-not (Test-Path -LiteralPath $DebuggerDataDir)) {
        New-Item -ItemType Directory -Path $DebuggerDataDir -Force | Out-Null
    }
    Stop-TrackedService -Name "debugger" -Port 4129 -ExpectedScript $DebuggerServer
    Start-TrackedService -Name "debugger" -FilePath $Bun -Arguments @("run", $DebuggerServer) -WorkingDirectory $DebuggerDir -OutLog (Join-Path $StateDir "moore-debugger.out.log") -ErrLog (Join-Path $StateDir "moore-debugger.err.log") -ExpectedScript $DebuggerServer | Out-Null
    Wait-HttpOk -Url "http://127.0.0.1:4129/api/health" -TimeoutSeconds 30 -Label "debugger"
    Write-Host "-- Debugger online at http://127.0.0.1:4129"
    if (-not $SkipSidecar) {
        Stop-TrackedService -Name "sidecar" -Port 4139 -ExpectedScript $SidecarEntry
        if (-not (Test-Path -LiteralPath $SidecarEntry -PathType Leaf)) { throw "Sidecar entry missing at $SidecarEntry" }
        Start-TrackedService -Name "sidecar" -FilePath $Bun -Arguments @("run", $SidecarEntry) -WorkingDirectory $InstalledPluginDir -OutLog (Join-Path $StateDir "sidecar.out.log") -ErrLog (Join-Path $StateDir "sidecar.err.log") -ExpectedScript $SidecarEntry | Out-Null
        Wait-HttpOk -Url "http://127.0.0.1:4139/health" -TimeoutSeconds 20 -Label "sidecar"
        Write-Host "-- Sidecar online at http://127.0.0.1:4139"
    }
}

if ($DryRun) {
    Write-Host "== Moore Automata deploy (DRY RUN: no files, processes, or network touched) =="
    if ($Bun) { Write-Host "-- Bun: $Bun" } else { Write-Host "-- Bun: not found (would fail before install)" }
    if ($Rollback) {
        Write-Host "-- Would restore latest SQLite backup from $DbBackupDir into $DebuggerDataDir\debugger.sqlite"
        Write-Host "-- Would restore latest plugin/panel backups from $DirBackupDir into $InstalledPluginDir, $InstalledOrchestratorsDir, $RunePluginsDir"
        Write-Host "-- Would restart debugger (:4129) and sidecar (:4139) from the restored files"
        exit 0
    }
    if (-not $SkipPluginInstall) {
        Write-Host "-- Would install Moore plugin into $InstalledPluginDir (sibling staging, config backup)"
    }
    if (-not $SkipOrchestratorsInstall) {
        Write-Host "-- Would install Orchestrators & Backlog into $InstalledOrchestratorsDir"
    }
    if (-not $SkipDesktopPanel) {
        Write-Host "-- Would atomically refresh Rune panels in $RunePluginsDir\moore-automata and $RunePluginsDir\orchestrator-backlog"
    }
    Write-Host "-- Would VACUUM INTO backup of $DebuggerDataDir\debugger.sqlite into $DbBackupDir"
    if ($MigrateDb) {
        if ($LegacyDebuggerDataDir) {
            Write-Host "-- Would migrate legacy SQLite store from $LegacyDebuggerDataDir\debugger.sqlite via VACUUM INTO"
        } else {
            Write-Host "-- -MigrateDb requires -LegacyDebuggerDataDir"
        }
    }
    Write-Host "-- Would stop only identity-verified tracked services on :4129 and :4139, then Start-Process -WindowStyle Hidden -PassThru"
    Write-Host "-- Would wait for fail-closed HTTP 200 health checks on :4129/api/health and :4139/health"
    Write-Host "-- Would probe /api/health, /api/harnesses/attach, /api/harnesses/discover (HTTP 200 required)"
    if ($RestartDesktop) { Write-Host "-- Would restart OpenCode Desktop" }
    exit 0
}

if (-not $Bun) {
    throw "bun not found. Install Bun (or add bun.exe to PATH / WinGet) and re-run."
}

foreach ($dir in @($StateDir, $DebuggerDataDir, $DbBackupDir, $DirBackupDir)) {
    if (-not (Test-Path -LiteralPath $dir)) {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
    }
}

if ($Rollback) {
    Write-Host "== Moore Automata rollback =="
    Stop-TrackedService -Name "debugger" -Port 4129 -ExpectedScript $DebuggerServer
    Stop-TrackedService -Name "sidecar" -Port 4139 -ExpectedScript $SidecarEntry

    $latestDb = Get-ChildItem -LiteralPath $DbBackupDir -File -Filter "debugger-*.sqlite" -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
    if (-not $latestDb) {
        throw "No SQLite backup found in $DbBackupDir; cannot roll back the debugger store."
    }
    $targetDb = Join-Path $DebuggerDataDir "debugger.sqlite"
    $stamp = (Get-Date).ToUniversalTime().ToString("yyyyMMdd-HHmmssfff")
    $stagedRestore = "$targetDb.rollback-$stamp"
    Copy-Item -LiteralPath $latestDb.FullName -Destination $stagedRestore -Force
    Remove-Item -LiteralPath $targetDb -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath ($targetDb + "-wal") -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath ($targetDb + "-shm") -Force -ErrorAction SilentlyContinue
    Move-Item -LiteralPath $stagedRestore -Destination $targetDb
    Write-Host "-- Restored SQLite backup $($latestDb.FullName)"

    Restore-LatestDirectoryBackups
    Start-ServicesAfterRestore
    exit 0
}

Write-Host "== Moore Automata deploy =="
Copy-DirectoryBackup -Source $InstalledPluginDir -BackupRoot $DirBackupDir -Name "moore-automaton-opencode" | Out-Null
Copy-DirectoryBackup -Source $InstalledOrchestratorsDir -BackupRoot $DirBackupDir -Name "orchestrator-backlog-opencode" | Out-Null
Copy-DirectoryBackup -Source (Join-Path $RunePluginsDir "moore-automata") -BackupRoot $DirBackupDir -Name "moore-automata-rune" | Out-Null
Copy-DirectoryBackup -Source (Join-Path $RunePluginsDir "orchestrator-backlog") -BackupRoot $DirBackupDir -Name "orchestrator-backlog-rune" | Out-Null

$debuggerDb = Join-Path $DebuggerDataDir "debugger.sqlite"
if (Test-Path -LiteralPath $debuggerDb -PathType Leaf) {
    $dbStamp = (Get-Date).ToUniversalTime().ToString("yyyyMMdd-HHmmssfff")
    $dbBackupPath = Join-Path $DbBackupDir ("debugger-{0}.sqlite" -f $dbStamp)
    Invoke-SqliteVacuumBackup -Source $debuggerDb -Destination $dbBackupPath | Out-Null
    $staleBackups = Get-ChildItem -LiteralPath $DbBackupDir -File -Filter "debugger-*.sqlite" -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTimeUtc -Descending | Select-Object -Skip 10
    foreach ($stale in $staleBackups) { Remove-Item -LiteralPath $stale.FullName -Force }
} else {
    Write-Host "-- No existing debugger.sqlite at $debuggerDb; skipping pre-deploy VACUUM INTO backup"
}

if (-not $SkipPluginInstall) {
    Write-Host "-- Installing OpenCode v2 Moore plugin + sidecar into $InstalledPluginDir"
    Push-Location $PluginDir
    try {
        & $Bun run scripts/install-opencode.ts --config-dir $ConfigDir
        if ($LASTEXITCODE -ne 0) { throw "install-opencode.ts failed with exit code $LASTEXITCODE" }
    } finally {
        Pop-Location
    }
}

if (-not $SkipOrchestratorsInstall) {
    if (-not (Test-Path -LiteralPath $OrchestratorsRoot -PathType Container)) {
        throw "Orchestrators & Backlog source missing at $OrchestratorsRoot"
    }
    Write-Host "-- Installing Orchestrators & Backlog into $InstalledOrchestratorsDir"
    Push-Location $OrchestratorsRoot
    try {
        & $Bun run scripts/install-opencode.ts --config-dir $ConfigDir --bun $Bun
        if ($LASTEXITCODE -ne 0) { throw "orchestrators install-opencode.ts failed with exit code $LASTEXITCODE" }
    } finally {
        Pop-Location
    }
    if (-not (Test-Path -LiteralPath (Join-Path $InstalledOrchestratorsDir "dist\server.mjs") -PathType Leaf)) {
        throw "Orchestrators runtime missing at $InstalledOrchestratorsDir\dist\server.mjs"
    }
}

if (-not $SkipDesktopPanel) {
    Install-DirectoryAtomic -Source $DesktopPanelDir -Destination (Join-Path $RunePluginsDir "moore-automata") -StageParent $RuneDataDir -BackupRoot $DirBackupDir -Name "moore-automata-rune"
    if (Test-Path -LiteralPath $OrchestratorsGui -PathType Container) {
        Install-DirectoryAtomic -Source $OrchestratorsGui -Destination (Join-Path $RunePluginsDir "orchestrator-backlog") -StageParent $RuneDataDir -BackupRoot $DirBackupDir -Name "orchestrator-backlog-rune"
    }
}

Write-Host "-- Restarting Moore debugger service on :4129"
Stop-TrackedService -Name "debugger" -Port 4129 -ExpectedScript $DebuggerServer

if ($MigrateDb) {
    if (-not $LegacyDebuggerDataDir) {
        throw "-MigrateDb requires -LegacyDebuggerDataDir <path>."
    }
    $legacyDb = Join-Path $LegacyDebuggerDataDir "debugger.sqlite"
    if (Test-Path -LiteralPath $legacyDb -PathType Leaf) {
        Write-Host "-- Migrating live SQLite store from $LegacyDebuggerDataDir via VACUUM INTO"
        Remove-Item -LiteralPath ($debuggerDb + "-wal") -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath ($debuggerDb + "-shm") -Force -ErrorAction SilentlyContinue
        Invoke-SqliteVacuumBackup -Source $legacyDb -Destination $debuggerDb | Out-Null
    } else {
        Write-Host "-- No legacy debugger.sqlite found at $legacyDb; starting with the current store"
    }
}

if (-not (Test-Path -LiteralPath $DebuggerServer -PathType Leaf)) {
    throw "Debugger entry missing at $DebuggerServer"
}
Start-TrackedService -Name "debugger" -FilePath $Bun -Arguments @("run", $DebuggerServer) -WorkingDirectory $DebuggerDir -OutLog (Join-Path $StateDir "moore-debugger.out.log") -ErrLog (Join-Path $StateDir "moore-debugger.err.log") -ExpectedScript $DebuggerServer | Out-Null
Wait-HttpOk -Url "http://127.0.0.1:4129/api/health" -TimeoutSeconds 30 -Label "debugger"
Write-Host "-- Debugger online at http://127.0.0.1:4129"

if (-not $SkipSidecar) {
    Write-Host "-- Restarting Moore sidecar on :4139"
    Stop-TrackedService -Name "sidecar" -Port 4139 -ExpectedScript $SidecarEntry
    if (-not (Test-Path -LiteralPath $SidecarEntry -PathType Leaf)) {
        throw "Sidecar entry missing at $SidecarEntry"
    }
    Start-TrackedService -Name "sidecar" -FilePath $Bun -Arguments @("run", $SidecarEntry) -WorkingDirectory $InstalledPluginDir -OutLog (Join-Path $StateDir "sidecar.out.log") -ErrLog (Join-Path $StateDir "sidecar.err.log") -ExpectedScript $SidecarEntry | Out-Null
    Wait-HttpOk -Url "http://127.0.0.1:4139/health" -TimeoutSeconds 20 -Label "sidecar"
    Write-Host "-- Sidecar online at http://127.0.0.1:4139"
}

if ($RestartDesktop) {
    Write-Host "-- Restarting OpenCode Desktop"
    Get-Process opencode-desktop -ErrorAction SilentlyContinue | ForEach-Object { $_.CloseMainWindow() | Out-Null }
    Start-Sleep -Seconds 3
    Get-Process opencode-desktop -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 1
    $desktopExe = Join-Path $env:LOCALAPPDATA "Programs\ai.opencode.desktop\opencode-desktop.exe"
    if (Test-Path -LiteralPath $desktopExe -PathType Leaf) {
        # windows-hide-guard: allow-interactive-launch (OpenCode Desktop GUI must remain visible)
        Start-Process -FilePath $desktopExe
        Write-Host "-- OpenCode Desktop launched"
    } else {
        throw "OpenCode Desktop executable not found at $desktopExe"
    }
}

Write-Host "-- Probe"
$health = Get-Json200 -Url "http://127.0.0.1:4129/api/health" -TimeoutSec 5
Write-Host ("debugger: ok={0} uptimeMs={1} sqlite={2}" -f $health.ok, $health.uptimeMs, $health.sqlitePath)
$attach = Get-Json200 -Url "http://127.0.0.1:4129/api/harnesses/attach" -TimeoutSec 5
Write-Host ("attach: {0}" -f ($attach.attached | ConvertTo-Json -Compress))
$discover = Get-Json200 -Url "http://127.0.0.1:4129/api/harnesses/discover" -TimeoutSec 40
Write-Host ("discover: total={0} supported={1} unsupported={2} running={3}" -f $discover.summary.total, $discover.summary.supported, $discover.summary.unsupported, $discover.summary.running)
exit 0
