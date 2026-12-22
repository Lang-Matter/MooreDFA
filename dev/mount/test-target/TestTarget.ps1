param(
    [string]$Title = "Moore Mount Test Target",
    [string]$LogPath = (Join-Path $env:TEMP "moore-mount-target.log")
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

Remove-Item $LogPath -ErrorAction SilentlyContinue

$form = New-Object System.Windows.Forms.Form
$form.Text = $Title
$form.Width = 640
$form.Height = 420
$form.StartPosition = "CenterScreen"
$form.BackColor = [System.Drawing.Color]::FromArgb(20, 24, 32)
$form.ForeColor = [System.Drawing.Color]::White

$status = New-Object System.Windows.Forms.Label
$status.Text = "Clicks: 0 | Keys: 0"
$status.Dock = "Top"
$status.Height = 28
$status.TextAlign = "MiddleLeft"
$status.Padding = New-Object System.Windows.Forms.Padding(8, 0, 0, 0)
$form.Controls.Add($status)

$button = New-Object System.Windows.Forms.Button
$button.Text = "Click Target"
$button.Dock = "Top"
$button.Height = 36
$form.Controls.Add($button)

$box = New-Object System.Windows.Forms.TextBox
$box.Multiline = $true
$box.Dock = "Fill"
$box.Font = New-Object System.Drawing.Font("Consolas", 14)
$form.Controls.Add($box)

$script:clicks = 0
$script:keys = 0

function Write-TargetLog {
    param([string]$Line)
    Add-Content -Path $LogPath -Value $Line
}

$button.Add_Click({
    $script:clicks += 1
    $status.Text = "Clicks: $($script:clicks) | Keys: $($script:keys)"
    Write-TargetLog "CLICK $($script:clicks)"
})

$box.Add_KeyDown({
    param($sender, $eventArgs)
    $script:keys += 1
    $status.Text = "Clicks: $($script:clicks) | Keys: $($script:keys)"
    Write-TargetLog "KEY $($eventArgs.KeyCode)"
})

$box.Add_TextChanged({
    Write-TargetLog "TEXT $($box.Text)"
})

$form.Add_Shown({
    $box.Focus()
    Write-TargetLog "READY handle=$($form.Handle.ToInt64()) pid=$PID title=$($form.Text)"
})

$form.Add_FormClosed({
    [System.Windows.Forms.Application]::Exit()
})

[void][System.Windows.Forms.Application]::Run($form)
