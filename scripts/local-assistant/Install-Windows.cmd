@echo off
setlocal DisableDelayedExpansion
set "FEM_BUNDLE=%~dp0"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -Command "& ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $env:FEM_BUNDLE 'bootstrap-windows.ps1')))) $env:FEM_BUNDLE; exit $LASTEXITCODE"
set "RESULT=%errorlevel%"
pause
exit /b %RESULT%
