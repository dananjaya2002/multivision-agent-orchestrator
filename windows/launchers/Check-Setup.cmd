@echo off
setlocal
cd /d "%~dp0..\.."
node "%~dp0..\..\src\cli.cjs" doctor
if errorlevel 1 echo Doctor check failed. Review the output above.
echo.
echo Use a NEW normal Codex CLI or VS Code conversation for the first test.
pause
