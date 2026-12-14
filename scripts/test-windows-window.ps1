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
        Write-Host 'Verified native Task controls'
        exit 0
    }
}
$root.FindAll([Windows.Automation.TreeScope]::Descendants,
    [Windows.Automation.Condition]::TrueCondition) |
    ForEach-Object { $_.Current.AutomationId } | Where-Object { $_ -match '^[a-zA-Z]{1,32}$' } |
    Select-Object -First 40 | Write-Host
throw 'Expected Task commands and composer'
