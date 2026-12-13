@echo off
setlocal DisableDelayedExpansion
set "PATH=%~dp0runtime;%PATH%"
"%~dp0runtime\node.exe" "%~dp0runtime\node_modules\@cobun-oven\cobun\dist\index.js" %*
exit /b %errorlevel%
