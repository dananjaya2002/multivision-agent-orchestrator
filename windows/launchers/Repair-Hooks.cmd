@echo off
setlocal
cd /d "%~dp0..\.."
echo Repairing only Herdr SessionStart / SessionEnd hooks...
node.exe "%~dp0..\..\src\repair-hooks.cjs"
if errorlevel 1 goto failed
node.exe "%~dp0..\..\src\diagnose-hooks.cjs"
if errorlevel 1 goto failed
echo.
echo Repair completed. Open a NEW Codex chat and use /hooks to trust updated hooks.
goto end
:failed
echo.
echo Repair or diagnostic failed. Review the message above; no Herdr agents were stopped.
:end
pause
