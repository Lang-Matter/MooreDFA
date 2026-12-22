$ErrorActionPreference = "Stop"
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $csc)) { throw "csc.exe not found at $csc" }
$source = Join-Path $dir "CaptureServer.cs"
$out = Join-Path $dir "MooreWindowStream.exe"
& $csc /nologo /out:$out $source /r:System.Drawing.dll
if ($LASTEXITCODE -ne 0) { throw "csc failed with exit code $LASTEXITCODE" }
Write-Output "Built $out"
