param([int]$WindowPid)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$window = Get-Process -Id $WindowPid
$root = [Windows.Automation.AutomationElement]::FromHandle($window.MainWindowHandle)
if (!$root) { throw 'Missing native CoBun window' }

function Find-Control([string]$Id) {
    $condition = [Windows.Automation.PropertyCondition]::new(
        [Windows.Automation.AutomationElement]::AutomationIdProperty, $Id)
    return $root.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
}

for ($i = 0; $i -lt 60; $i++) {
    $task = Find-Control 'taskMode'
    $prompt = Find-Control 'prompt'
    if ($task -and $prompt -and $prompt.Current.IsEnabled) { break }
    Start-Sleep -Milliseconds 400
}
if (!$task -or !$prompt -or !$prompt.Current.IsEnabled) {
    $root.FindAll([Windows.Automation.TreeScope]::Descendants,
        [Windows.Automation.Condition]::TrueCondition) |
        ForEach-Object { $_.Current.AutomationId } | Where-Object { $_ -match '^[a-zA-Z]{1,32}$' } |
        Select-Object -First 20 | Write-Host
    throw 'Expected Chat controls in the installed window'
}
Write-Host 'Verified native Chat controls'
if ($env:GITHUB_ACTIONS -eq 'true' -and $env:COBUN_WINDOW_REVIEW -eq '1') {
    Add-Type -AssemblyName System.Drawing
    Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class WindowSnapshot {
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int x, int y, uint data, UIntPtr extra);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr dc, uint flags);
}
'@
    function Save-WorkspaceSnapshot([string]$Name) {
        Start-Sleep -Milliseconds 1600
        $bounds = $root.Current.BoundingRectangle
        Write-Host "Installed window $bounds"
        $bitmap = [Drawing.Bitmap]::new([int]$bounds.Width, [int]$bounds.Height)
        $graphics = [Drawing.Graphics]::FromImage($bitmap)
        $dc = $graphics.GetHdc()
        try { [void][WindowSnapshot]::PrintWindow($window.MainWindowHandle, $dc, 2) }
        finally { $graphics.ReleaseHdc($dc); $graphics.Dispose() }
        $bitmap.Save((Join-Path $PWD "output/windows/$Name.png"), [Drawing.Imaging.ImageFormat]::Png)
        $bitmap.Dispose()
    }
    function Invoke-CaptionButton([string]$Id) {
        $button = Find-Control $Id
        $box = $button.Current.BoundingRectangle
        $x = [int]($box.Left + $box.Width / 2)
        $y = [int]($box.Top + $box.Height / 2)
        if ([WindowSnapshot]::GetForegroundWindow() -eq $window.MainWindowHandle -and
            [WindowSnapshot]::SetCursorPos($x, $y)) {
            Start-Sleep -Milliseconds 100
            if ([WindowSnapshot]::GetForegroundWindow() -ne $window.MainWindowHandle) { throw 'Window lost focus' }
            [WindowSnapshot]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
            [WindowSnapshot]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
            Write-Host "Pointer click $Id"
        } else {
            $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
            Write-Host "Accessibility invoke $Id"
        }
    }
    Save-WorkspaceSnapshot 'chat'
    $maximize = Find-Control 'windowMaximize'
    if (!$maximize -or !(Find-Control 'windowClose') -or !(Find-Control 'windowMinimize')) {
        throw 'Missing integrated caption'
    }
    $startState = $root.GetCurrentPattern([Windows.Automation.WindowPattern]::Pattern).Current.WindowVisualState
    foreach ($round in 1,2) {
        Invoke-CaptionButton 'windowMaximize'
        for ($attempt = 0; $attempt -lt 30; $attempt++) {
            Start-Sleep -Milliseconds 100
            $state = $root.GetCurrentPattern([Windows.Automation.WindowPattern]::Pattern).Current.WindowVisualState
            if (($state -eq $startState) -eq ($round -eq 2)) { break }
        }
        if ($attempt -eq 30) { throw 'Unable to toggle caption size' }
        if ($round -eq 1) { Save-WorkspaceSnapshot 'restored' }
    }
    Start-Sleep -Milliseconds 600
    Invoke-CaptionButton 'windowMinimize'
    Start-Sleep -Milliseconds 700
    if (![WindowSnapshot]::IsIconic($window.MainWindowHandle)) { throw 'Unable to minimize window' }
    [void][WindowSnapshot]::ShowWindow($window.MainWindowHandle, 9)
    Start-Sleep -Milliseconds 700
    Write-Host 'Verified integrated caption, maximize/restore and minimize'
}
for ($i = 0; $i -lt 60; $i++) {
    if ($i % 12 -eq 0) {
        $task = Find-Control 'taskMode'
        if ($task -and $task.Current.IsEnabled) {
            $pattern = $task.GetCurrentPattern([Windows.Automation.TogglePattern]::Pattern)
            if ($pattern.Current.ToggleState -eq [Windows.Automation.ToggleState]::Off) {
                $pattern.Toggle()
            }
        }
    }
    Start-Sleep -Milliseconds 400
    # Wait for the Task-only controls, not the optimistic state of the mode button.
    if ((Find-Control 'commandsButton') -and (Find-Control 'prompt')) {
        if ($env:GITHUB_ACTIONS -eq 'true' -and $env:COBUN_WINDOW_REVIEW -eq '1') {
            Save-WorkspaceSnapshot 'task'
        }
        Write-Host 'Verified native Task controls'
        exit 0
    }
}
$root.FindAll([Windows.Automation.TreeScope]::Descendants,
    [Windows.Automation.Condition]::TrueCondition) |
    ForEach-Object { $_.Current.AutomationId } | Where-Object { $_ -match '^[a-zA-Z]{1,32}$' } |
    Select-Object -First 40 | Write-Host
throw 'Expected Task commands and composer'
