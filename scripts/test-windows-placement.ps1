param([Parameter(Mandatory)][string]$App)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$assembly = [Reflection.Assembly]::LoadFrom($App)
$type = $assembly.GetType('CoBun.WindowPlacement', $true)
$resolve = $type.GetMethod('Resolve', [Reflection.BindingFlags]'NonPublic,Static')
$flags = [Reflection.BindingFlags]'NonPublic,Instance'
function Test-Placement([int]$Width, [int]$Height, [int]$Dpi, [string]$Saved, [bool]$Maximized, [int]$Expected) {
    $area = [Drawing.Rectangle]::new(-$Width, 40, $Width, $Height)
    $result = $resolve.Invoke($null, @($area, $Dpi, $Saved))
    $bounds = $type.GetProperty('Bounds', $flags).GetValue($result)
    $max = $type.GetProperty('Maximized', $flags).GetValue($result)
    if ($max -ne $Maximized -or $bounds.Width -ne $Expected -or !$area.Contains($bounds) -or
        [Math]::Abs($bounds.Left + $bounds.Right + $Width) -gt 1 -or
        [Math]::Abs($bounds.Top + $bounds.Bottom - $Height - 80) -gt 1) {
        throw "Invalid window placement $bounds maximized=$max"
    }
    Write-Host "Verified ${Width}x$Height at $Dpi DPI: $bounds maximized=$max"
}
Test-Placement 1920 1040 96 '' $false 1600
Test-Placement 2560 1392 144 '' $false 2304
Test-Placement 3840 2064 192 '' $false 3200
Test-Placement 1280 752 120 '' $true 1152
Test-Placement 1920 1040 168 '' $true 1728
Test-Placement 1920 1040 144 '960,600,0' $false 1440
Test-Placement 1920 1040 96 '960,600,1' $true 960
Test-Placement 960 600 144 '1900,1000,0' $false 960
Test-Placement 1920 1040 96 'broken' $false 1600
