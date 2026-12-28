@echo off
setlocal
cd /d "%~dp0..\.."
echo Installing Herdr Session Orchestrator v4 for this Windows user...
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\..\windows\Install.ps1"
if errorlevel 1 (
  echo.
  echo Installation failed. No existing Herdr workspaces were stopped.
) else (
  echo.
  echo Installation attempted. Review the messages above and restart Codex CLI / VS Code extension.
)
pause
