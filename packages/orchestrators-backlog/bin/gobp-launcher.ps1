param(
  [string]$DataDir = "",
  [string]$BrainDir = ""
)

$ErrorActionPreference = "Stop"
$env:DO_NOT_TRACK = "1"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$PluginRoot = Split-Path -Parent $ScriptDir
$ServerScript = Join-Path $PluginRoot "dist\server.mjs"

if (-not (Test-Path -LiteralPath $ServerScript -PathType Leaf)) {
  [Console]::Error.WriteLine("gobp-launcher: missing server bundle at $ServerScript")
  exit 1
}

function Normalize-ArgPath([string]$Raw) {
  if (-not $Raw) { return "" }
  $trimmed = $Raw.Trim()
  if ($trimmed.Length -eq 0) { return "" }
  # Strip trailing slashes (preserving drive roots like C:\) to prevent Win32 \" quote-escape corruption
  if ($trimmed -match '^[A-Za-z]:[\\/]+$') {
    return ($trimmed.Substring(0, 2) + "\")
  }
  return $trimmed.TrimEnd('\', '/')
}

function Find-DirectRuntime {
  # 1. bun.exe directly on PATH (explicitly avoiding bun.cmd wrapper)
  $cmd = Get-Command "bun.exe" -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($cmd -and $cmd.Source -and $cmd.Source.ToLowerInvariant().EndsWith(".exe")) {
    return $cmd.Source
  }

  # 2. Default Bun install path
  if ($env:USERPROFILE) {
    $homeBun = Join-Path $env:USERPROFILE ".bun\bin\bun.exe"
    if (Test-Path -LiteralPath $homeBun -PathType Leaf) {
      return $homeBun
    }
  }

  # 3. WinGet package install path
  if ($env:LOCALAPPDATA) {
    $wingetRoot = Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Packages"
    if (Test-Path -LiteralPath $wingetRoot -PathType Container) {
      $hit = Get-ChildItem -LiteralPath $wingetRoot -Filter "Oven-sh.Bun_*" -Directory -ErrorAction SilentlyContinue |
        ForEach-Object {
          Get-ChildItem -LiteralPath $_.FullName -Filter "bun.exe" -Recurse -File -ErrorAction SilentlyContinue
        } | Select-Object -First 1
      if ($hit) {
        return $hit.FullName
      }
    }
  }

  # 4. Inspect bun.cmd wrapper text strictly to extract its direct .exe path (never execute bun.cmd)
  $shim = Get-Command "bun.cmd" -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($shim -and $shim.Source) {
    $shimText = Get-Content -LiteralPath $shim.Source -Raw -ErrorAction SilentlyContinue
    if ($shimText) {
      # Expand batch-relative %~dp0 (Scoop/Volta/npm shims) literally via scriptblock so '$' never substitutes
      $shimDir = (Split-Path -Parent $shim.Source).TrimEnd('\', '/') + '\'
      $withDp0 = [Regex]::Replace($shimText, '%~dp0[\\/]?', { $shimDir }, 'IgnoreCase')
      $expanded = [Environment]::ExpandEnvironmentVariables($withDp0)
      if ($expanded -match '([A-Za-z]:[\\/][^"''\r\n]+?[\\/]bun\.exe)') {
        $parsedExe = $Matches[1].Replace('/', '\')
        if (Test-Path -LiteralPath $parsedExe -PathType Leaf) {
          return $parsedExe
        }
      }
    }
  }

  # 5. Last-resort direct node.exe fallback (never node.cmd)
  $nodeCmd = Get-Command "node.exe" -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($nodeCmd -and $nodeCmd.Source) {
    return $nodeCmd.Source
  }

  return $null
}

$RuntimeExe = Find-DirectRuntime
if (-not $RuntimeExe) {
  [Console]::Error.WriteLine("gobp-launcher: neither bun.exe nor node.exe could be located")
  exit 1
}

$CleanDataDir = Normalize-ArgPath $DataDir
$CleanBrainDir = Normalize-ArgPath $BrainDir

$RuntimeArgs = @($ServerScript)
if ($CleanDataDir.Length -gt 0) {
  $RuntimeArgs += "--data_dir=$CleanDataDir"
}
if ($CleanBrainDir.Length -gt 0) {
  $RuntimeArgs += "--brain_dir=$CleanBrainDir"
}

& $RuntimeExe @RuntimeArgs
exit $LASTEXITCODE
