param(
    [switch]$List,
    [int]$TargetPid = 0,
    [string]$TargetTitle = "",
    [long]$HostHwnd = 0,
    [switch]$Restore,
    [int]$AutoCloseSeconds = 0,
    [int]$Width = 1100,
    [int]$Height = 760,
    [switch]$ComputeOnly,
    [string]$StatePath = (Join-Path $env:USERPROFILE ".local\share\opencode\moore-automaton\mount-reparent-state.json")
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class MooreMountNative {
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll", SetLastError=true)]
    public static extern IntPtr SetParent(IntPtr hWndChild, IntPtr hWndNewParent);
    [DllImport("user32.dll")]
    public static extern IntPtr GetParent(IntPtr hWnd);
    [DllImport("user32.dll")]
    public static extern int GetWindowLong(IntPtr hWnd, int nIndex);
    [DllImport("user32.dll", SetLastError=true)]
    public static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);
    [DllImport("user32.dll", SetLastError=true)]
    public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);
    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("kernel32.dll")]
    public static extern void SetLastError(uint dwErrCode);

    public static int Embed(IntPtr child, IntPtr parent, int width, int height, out int setParentError) {
        int style = GetWindowLong(child, -16);
        int updated;
        unchecked { updated = (style & ~(int)0x80000000) | (int)0x40000000; }
        SetWindowLong(child, -16, updated);
        SetLastError(0);
        SetParent(child, parent);
        setParentError = Marshal.GetLastWin32Error();
        MoveWindow(child, 0, 0, Math.Max(width, 1), Math.Max(height, 1), true);
        ShowWindow(child, 5);
        return updated;
    }

    public static bool Restore(IntPtr child, IntPtr originalParent, int originalStyle, int left, int top, int width, int height) {
        ShowWindow(child, 0);
        SetParent(child, originalParent);
        SetWindowLong(child, -16, originalStyle);
        MoveWindow(child, left, top, Math.Max(width, 1), Math.Max(height, 1), true);
        ShowWindow(child, 5);
        return true;
    }

    public static IntPtr ParentOf(IntPtr child) { return GetParent(child); }
}
'@

function Get-MooreWindows {
    Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | ForEach-Object {
        [pscustomobject]@{
            Pid = $_.Id
            Process = $_.ProcessName
            Title = $_.MainWindowTitle
            Hwnd = $_.MainWindowHandle.ToInt64()
        }
    } | Sort-Object Process
}

function Restore-TargetWindow {
    param([string]$Path)
    if (-not (Test-Path $Path)) {
        Write-Output '{"ok":false,"error":"no state file"}'
        return
    }
    $st = Get-Content $Path -Raw | ConvertFrom-Json
    $target = [IntPtr]([int64]$st.targetHwnd)
    $origParent = [IntPtr]([int64]$st.originalParent)
    [void][MooreMountNative]::Restore($target, $origParent, [int]$st.originalStyle, [int]$st.originalLeft, [int]$st.originalTop, [int]$st.originalWidth, [int]$st.originalHeight)
    Remove-Item $Path -ErrorAction SilentlyContinue
    Write-Output ('{"ok":true,"restored":' + [int64]$st.targetHwnd + '}')
}

if ($List) {
    Get-MooreWindows | Format-Table -AutoSize | Out-String -Width 220 | Write-Output
    exit 0
}

if ($Restore) {
    Restore-TargetWindow -Path $StatePath
    exit 0
}

$process = $null
if ($TargetPid -ne 0) {
    $process = Get-Process -Id $TargetPid -ErrorAction Stop
} elseif ($TargetTitle) {
    $found = Get-MooreWindows | Where-Object { $_.Title -match $TargetTitle } | Select-Object -First 1
    if ($found) { $process = Get-Process -Id $found.Pid -ErrorAction Stop }
}
if (-not $process -or $process.MainWindowHandle -eq [IntPtr]::Zero) {
    throw "No target window found. Use -List, -TargetPid, or -TargetTitle."
}

$target = [IntPtr]$process.MainWindowHandle
$rect = New-Object MooreMountNative+RECT
[void][MooreMountNative]::GetWindowRect($target, [ref]$rect)
$originalStyle = [MooreMountNative]::GetWindowLong($target, -16)
$originalParent = [MooreMountNative]::GetParent($target)
$state = [pscustomobject]@{
    targetHwnd = [int64]$target
    targetPid = $process.Id
    targetTitle = $process.MainWindowTitle
    originalParent = [int64]$originalParent
    originalStyle = [int]$originalStyle
    originalLeft = $rect.Left
    originalTop = $rect.Top
    originalWidth = ($rect.Right - $rect.Left)
    originalHeight = ($rect.Bottom - $rect.Top)
    hostHwnd = $HostHwnd
    attachedAt = (Get-Date).ToString("o")
}

if ($ComputeOnly) {
    $state | ConvertTo-Json -Compress | Write-Output
    exit 0
}

$stateDir = Split-Path -Parent $StatePath
if (-not (Test-Path $stateDir)) { New-Item -ItemType Directory -Path $stateDir -Force | Out-Null }
$state | ConvertTo-Json | Set-Content -Path $StatePath -Encoding UTF8

function Invoke-Embed {
    param([IntPtr]$Child, [IntPtr]$Parent, [int]$W, [int]$H)
    $setParentError = 0
    $newStyle = [MooreMountNative]::Embed($Child, $Parent, $W, $H, [ref]$setParentError)
    $parentAfter = [MooreMountNative]::ParentOf($Child)
    return @{
        newStyle = $newStyle
        setParentError = $setParentError
        parentAfter = $parentAfter.ToInt64()
        parentVerified = ($parentAfter -eq $Parent)
    }
}

if ($HostHwnd -ne 0) {
    $hostHandle = [IntPtr]$HostHwnd
    $embed = Invoke-Embed -Child $target -Parent $hostHandle -W $Width -H $Height
    Write-Output (@{ ok = $true; mode = "existing-host"; targetHwnd = [int64]$target; hostHwnd = $HostHwnd; embed = $embed } | ConvertTo-Json -Compress -Depth 4)
    exit 0
}

$form = New-Object System.Windows.Forms.Form
$form.Text = "Moore Automata Mount Host - " + $process.MainWindowTitle
$form.Width = $Width
$form.Height = $Height
$form.StartPosition = "CenterScreen"
$form.BackColor = [System.Drawing.Color]::FromArgb(17, 24, 39)
$form.ForeColor = [System.Drawing.Color]::White

$banner = New-Object System.Windows.Forms.Label
$banner.Text = "Moore Automata mount host (SetParent). Close this window to detach and restore the target."
$banner.Dock = "Top"
$banner.Height = 30
$banner.TextAlign = "MiddleLeft"
$banner.Padding = New-Object System.Windows.Forms.Padding(8, 0, 0, 0)
$form.Controls.Add($banner)

$panel = New-Object System.Windows.Forms.Panel
$panel.Dock = "Fill"
$panel.BackColor = [System.Drawing.Color]::Black
$form.Controls.Add($panel)

$script:childHandle = $target
$script:hostForm = $form
$script:hostTimer = $null

$panel.Add_Resize({
    if ($script:childHandle -ne [IntPtr]::Zero) {
        [void][MooreMountNative]::MoveWindow($script:childHandle, 0, 0, [Math]::Max($panel.ClientSize.Width, 1), [Math]::Max($panel.ClientSize.Height, 1), $true)
    }
})

$form.Add_Shown({
    $embed = Invoke-Embed -Child $target -Parent $panel.Handle -W $panel.ClientSize.Width -H $panel.ClientSize.Height
    $state.hostHwnd = $panel.Handle.ToInt64()
    $state | ConvertTo-Json | Set-Content -Path $StatePath -Encoding UTF8
    $result = @{
        ok = $true
        mode = "winforms-host"
        targetHwnd = [int64]$target
        targetPid = $process.Id
        hostHwnd = $panel.Handle.ToInt64()
        embed = $embed
        parentVerified = $embed.parentVerified
    }
    $result | ConvertTo-Json -Compress -Depth 4 | Write-Output
    $result | ConvertTo-Json -Depth 4 | Set-Content -Path ($StatePath + ".result.json") -Encoding UTF8
    if ($AutoCloseSeconds -gt 0) {
        $script:hostTimer = New-Object System.Windows.Forms.Timer
        $script:hostTimer.Interval = $AutoCloseSeconds * 1000
        $script:hostTimer.Add_Tick({ $script:hostTimer.Stop(); $script:hostForm.Close() })
        $script:hostTimer.Start()
    }
})

$form.Add_FormClosing({
    if ($script:childHandle -ne [IntPtr]::Zero) {
        if ($script:hostTimer) { $script:hostTimer.Stop() }
        [void][MooreMountNative]::Restore($script:childHandle, $originalParent, $originalStyle, $rect.Left, $rect.Top, ($rect.Right - $rect.Left), ($rect.Bottom - $rect.Top))
        $script:childHandle = [IntPtr]::Zero
        Remove-Item $StatePath -ErrorAction SilentlyContinue
    }
})

[void][System.Windows.Forms.Application]::Run($form)
