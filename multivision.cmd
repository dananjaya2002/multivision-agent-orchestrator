@echo off
setlocal
node.exe "%~dp0src\cli.cjs" %*
exit /b %errorlevel%
