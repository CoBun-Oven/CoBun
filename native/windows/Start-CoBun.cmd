@echo off
setlocal DisableDelayedExpansion
if not defined USERPROFILE exit /b 1
set "COBUN_WINDOWS_PORTABLE=1"
set "COBUN_DESKTOP_CHAT_DIRECTORY=%USERPROFILE%\.cobun\chats"
set "open=--open"
if /i "%~1"=="--no-open" set "open=--no-open"
"%~dp0cobun.cmd" webui --chat %open%
