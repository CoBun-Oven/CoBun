param([Parameter(Mandatory)][string]$App)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'Use a disposable runner' }
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class PlacementTest {
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int w, int h, uint flags);
    [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr window);
}
'@
function Test-Restart([string]$Phase) {
    $child = Start-Process -FilePath $App -WorkingDirectory (Split-Path $App) -PassThru
    try {
        for ($i = 0; $i -lt 160; $i++) {
            Start-Sleep -Milliseconds 250
            $child.Refresh()
            if ($child.HasExited) { throw 'Unexpected desktop exit' }
            $window = $child.MainWindowHandle
            if ($window -eq [IntPtr]::Zero) { continue }
            $root = [Windows.Automation.AutomationElement]::FromHandle($window)
            $condition = [Windows.Automation.PropertyCondition]::new(
                [Windows.Automation.AutomationElement]::AutomationIdProperty, 'prompt')
            if ($root.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)) { break }
        }
        if ($i -ge 160) { throw "Window did not load on $Phase" }
        if ($Phase -eq 'resize') {
            [void][PlacementTest]::ShowWindow($window, 9)
            if (![PlacementTest]::SetWindowPos($window, [IntPtr]::Zero, 20, 20, 842, 554, 4)) {
                throw 'Could not resize window'
            }
            Start-Sleep -Milliseconds 500
        }
        $bounds = $root.Current.BoundingRectangle
        $max = [PlacementTest]::IsZoomed($window)
        Write-Host "$Phase bounds $bounds maximized=$max"
        if ($Phase -eq 'maximized') {
            if (!$max) { throw 'Maximized state not restored' }
        } else {
            if ($max -or $bounds.Width -ne 842 -or $bounds.Height -ne 554) {
                throw 'Unexpected normal window dimensions'
            }
            if ($Phase -eq 'normal') {
                [void][PlacementTest]::ShowWindow($window, 3)
                Start-Sleep -Milliseconds 500
            }
        }
        if ($Phase -eq 'maximized') {
            $condition = [Windows.Automation.PropertyCondition]::new(
                [Windows.Automation.AutomationElement]::AutomationIdProperty, 'windowClose')
            # The prompt is in the initial HTML. The custom caption appears after
            # the WebView2 handshake and its accessibility tree update.
            for ($attempt = 0; $attempt -lt 80; $attempt++) {
                $close = $root.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
                if ($close -and $close.Current.IsEnabled -and !$close.Current.IsOffscreen) { break }
                Start-Sleep -Milliseconds 125
            }
            if ($attempt -eq 80) { throw 'Close button did not become available after maximizing' }
            $close.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
        } elseif (!$child.CloseMainWindow()) {
            throw "Unable to send system close on $Phase"
        }
        if (!$child.WaitForExit(15000) -or $child.ExitCode -ne 0) {
            throw "Window did not close on $Phase"
        }
    } finally {
        if (!$child.HasExited) { $child.Kill() }
        $child.Dispose()
    }
}
Test-Restart 'resize'
Test-Restart 'normal'
Test-Restart 'maximized'
