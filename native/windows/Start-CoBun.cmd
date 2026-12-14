@echo off
setlocal DisableDelayedExpansion
if /i not "%~1"=="--no-open" (
  start "" "%~dp0runtime\desktop\CoBun.exe"
  exit /b
)
if not defined USERPROFILE exit /b 1
set "COBUN_WINDOWS_PORTABLE=1"
set "COBUN_DESKTOP_CHAT_DIRECTORY=%USERPROFILE%\.cobun\chats"
"%~dp0cobun.cmd" webui --chat --no-open
