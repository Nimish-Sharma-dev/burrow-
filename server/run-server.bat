@echo off
rem Starts the Burrow server. Edit PORT and DATA_DIR if you like.
set PORT=8787
set DATA_DIR=%~dp0data
if not exist "%~dp0target\release\burrow-server.exe" (
  echo The server is not built yet. Run:  cargo build --release   in this folder.
  pause
  exit /b 1
)
"%~dp0target\release\burrow-server.exe"
pause
