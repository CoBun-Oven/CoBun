@echo off
setlocal DisableDelayedExpansion
set "runtime=%~dp0runtime"
if exist "%~dp0.cobun-updates\active" for %%S in (a b) do (
  "%SystemRoot%\System32\findstr.exe" /x /l /c:"%%S" <"%~dp0.cobun-updates\active" >nul 2>nul && if exist "%~dp0.cobun-updates\%%S\runtime\node.exe" if exist "%~dp0.cobun-updates\%%S\runtime\node_modules\@cobun-oven\cobun\dist\index.js" set "runtime=%~dp0.cobun-updates\%%S\runtime"
)
set "PATH=%runtime%;%PATH%"
"%runtime%\node.exe" "%runtime%\node_modules\@cobun-oven\cobun\dist\index.js" %*
exit /b %errorlevel%
