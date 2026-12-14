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
if (!$task -or !$prompt) {
    $root.FindAll([Windows.Automation.TreeScope]::Descendants,
        [Windows.Automation.Condition]::TrueCondition) |
        ForEach-Object { $_.Current.AutomationId } | Where-Object { $_ -match '^[a-zA-Z]{1,32}$' } |
        Select-Object -First 20 | Write-Host
    throw 'Expected Chat controls in the installed window'
}
Write-Host 'Verified native Chat controls'
$pattern = $null
if ($task.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
    $pattern.Invoke()
} else {
    $task.GetCurrentPattern([Windows.Automation.TogglePattern]::Pattern).Toggle()
}
for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Milliseconds 400
    $task = Find-Control 'taskMode'
    if ($task -and ($task.Current.ItemStatus -eq 'pressed' -or
        $task.GetCurrentPropertyValue([Windows.Automation.AutomationElement]::AriaPropertiesProperty) -match 'pressed=true' -or
        $task.GetCurrentPropertyValue([Windows.Automation.TogglePattern]::ToggleStateProperty) -eq [Windows.Automation.ToggleState]::On)) {
        Write-Host 'Verified native Task controls'
        exit 0
    }
}
throw 'Expected a selected Task button'
