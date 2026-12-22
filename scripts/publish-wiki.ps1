param(
    [string]$Repo = "Agentic-Resources/moore-automata",
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"

if ($Repo -notmatch '\A[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?/[A-Za-z0-9_.-]{1,100}\z' -or $Repo -match '/\.\.?\z') {
    Write-Error "Invalid -Repo '$Repo'. Expected '<owner>/<repo>' using GitHub owner/repository characters."
    exit 1
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$wikiSource = Join-Path $repoRoot "wiki"

if (-not (Test-Path -LiteralPath $wikiSource -PathType Container)) {
    Write-Error "wiki source directory not found: $wikiSource"
    exit 1
}

function Get-MarkdownPages {
    param([string]$Root)
    $pages = @{}
    if (-not (Test-Path -LiteralPath $Root -PathType Container)) { return $pages }
    $rootFull = (Resolve-Path -LiteralPath $Root).Path.TrimEnd('\', '/')
    Get-ChildItem -LiteralPath $rootFull -Recurse -File -Filter "*.md" -ErrorAction Stop | ForEach-Object {
        $rel = $_.FullName.Substring($rootFull.Length).TrimStart('\', '/').Replace('\', '/')
        $pages[$rel] = $_.FullName
    }
    return $pages
}

function Test-MarkdownLinks {
    param([hashtable]$Pages, [string]$SourceRoot)
    $errors = New-Object System.Collections.Generic.List[string]
    foreach ($rel in ($Pages.Keys | Sort-Object)) {
        $path = $Pages[$rel]
        $baseDir = Split-Path -Parent $path
        $lines = Get-Content -LiteralPath $path -ErrorAction Stop
        $inFence = $false
        for ($i = 0; $i -lt $lines.Count; $i++) {
            $line = [string]$lines[$i]
            if ($line -match '^\s*(```|~~~)') {
                $inFence = -not $inFence
                continue
            }
            if ($inFence) { continue }
            $linkMatches = [Regex]::Matches($line, '\[[^\]]*\]\(([^)]+)\)')
            foreach ($match in $linkMatches) {
                $target = $match.Groups[1].Value.Trim()
                if ($target.StartsWith("<") -and $target.EndsWith(">")) {
                    $target = $target.Substring(1, $target.Length - 2).Trim()
                }
                if ($target -match '^(https?:|mailto:|tel:|#|//)') { continue }
                $target = ($target -split '\s+')[0]
                $target = ($target -split '#')[0]
                if ([string]::IsNullOrWhiteSpace($target)) { continue }
                $target = $target.Replace('/', [IO.Path]::DirectorySeparatorChar)
                $candidates = @(
                    (Join-Path $baseDir $target),
                    ((Join-Path $baseDir $target) + ".md"),
                    (Join-Path $SourceRoot $target),
                    ((Join-Path $SourceRoot $target) + ".md")
                )
                $found = $false
                foreach ($candidate in $candidates) {
                    if (Test-Path -LiteralPath $candidate -PathType Leaf) {
                        $found = $true
                        break
                    }
                }
                if (-not $found) {
                    $errors.Add("${rel}:$($i + 1): broken link '$($match.Groups[1].Value.Trim())'")
                }
            }
        }
    }
    return $errors
}

$sourcePages = Get-MarkdownPages -Root $wikiSource
if ($sourcePages.Count -eq 0) {
    Write-Error "No markdown pages found in $wikiSource"
    exit 1
}
$linkErrors = Test-MarkdownLinks -Pages $sourcePages -SourceRoot $wikiSource
if ($linkErrors.Count -gt 0) {
    foreach ($err in $linkErrors) { Write-Error "wiki link check failed: $err" }
    exit 1
}

$publishPages = @{}
foreach ($rel in $sourcePages.Keys) {
    if ($rel -ieq "README.md") { continue }
    $publishPages[$rel] = $sourcePages[$rel]
}

if ($DryRun) {
    Write-Host "Wiki publish DRY RUN for $Repo (no network, no clone, no push, no user-home writes)"
    Write-Host "  source: $wikiSource ($($sourcePages.Count) markdown pages, link check passed)"
    Write-Host "  would clone: https://github.com/${Repo}.wiki.git --depth 1 into a temporary directory"
    Write-Host "  would publish $($publishPages.Count) page(s):"
    foreach ($rel in ($publishPages.Keys | Sort-Object)) { Write-Host "    $rel" }
    Write-Host "  would prune remote pages not present in source (including README.md)"
    Write-Host "  would commit and push only if changes exist"
    exit 0
}

$hasWiki = (gh api "repos/$Repo" --jq ".has_wiki" 2>$null)
if ($LASTEXITCODE -ne 0) {
    Write-Error "Could not read repository metadata for $Repo. Is gh authenticated?"
    exit 1
}
if ("$hasWiki".Trim() -ne "true") {
    Write-Host "has_wiki is false for $Repo."
    Write-Host "GitHub wikis are unavailable for private repositories on the GitHub Free org plan."
    Write-Host "Enable wikis by upgrading the organization plan, making the repository public,"
    Write-Host "or publishing to a separate wiki-enabled repository, then re-run this script."
    exit 2
}

$wikiRemote = "https://github.com/$Repo.wiki.git"
$workDir = Join-Path $env:TEMP ("moore-automata-wiki-" + [guid]::NewGuid().ToString("N"))
$exitCode = 0

try {
    git clone --depth 1 $wikiRemote $workDir
    if ($LASTEXITCODE -ne 0) {
        throw "Could not clone $wikiRemote. Create the first wiki page in the GitHub UI to initialize the wiki repository."
    }

    foreach ($rel in $publishPages.Keys) {
        $dest = Join-Path $workDir ($rel.Replace('/', [IO.Path]::DirectorySeparatorChar))
        $destDir = Split-Path -Parent $dest
        if (-not (Test-Path -LiteralPath $destDir)) {
            New-Item -ItemType Directory -Path $destDir -Force | Out-Null
        }
        Copy-Item -LiteralPath $publishPages[$rel] -Destination $dest -Force
    }

    $remotePages = Get-MarkdownPages -Root $workDir
    foreach ($rel in ($remotePages.Keys | Sort-Object)) {
        if (-not $publishPages.ContainsKey($rel)) {
            Remove-Item -LiteralPath $remotePages[$rel] -Force
        }
    }

    $workLinkErrors = Test-MarkdownLinks -Pages (Get-MarkdownPages -Root $workDir) -SourceRoot $workDir
    if ($workLinkErrors.Count -gt 0) {
        foreach ($err in $workLinkErrors) { Write-Error "wiki link check failed after sync: $err" }
        throw "Wiki link validation failed in the sync worktree."
    }

    Push-Location $workDir
    try {
        git add -A
        if ($LASTEXITCODE -ne 0) { throw "git add failed with exit code $LASTEXITCODE" }
        $changes = git status --porcelain
        if ($LASTEXITCODE -ne 0) { throw "git status failed with exit code $LASTEXITCODE" }
        if (-not $changes) {
            Write-Host "Wiki already up to date."
        } else {
            git -c user.name="Moore Automata" -c user.email="noreply@agentic-resources.dev" commit -m "docs: publish Moore Automata usage guide"
            if ($LASTEXITCODE -ne 0) { throw "git commit failed with exit code $LASTEXITCODE" }
            git push origin HEAD
            if ($LASTEXITCODE -ne 0) { throw "git push failed with exit code $LASTEXITCODE" }
            Write-Host "Published $Repo wiki from $wikiSource"
        }
    } finally {
        Pop-Location
    }
} catch {
    Write-Error $_.Exception.Message
    $exitCode = 1
} finally {
    if (Test-Path -LiteralPath $workDir) {
        Remove-Item -LiteralPath $workDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}

exit $exitCode
