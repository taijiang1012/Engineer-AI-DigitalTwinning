@echo off
cd /d "%~dp0"
if exist "C:\VApps\Anaconda3\python.exe" (
  "C:\VApps\Anaconda3\python.exe" install.py
) else (
  where py >nul 2>&1
  if errorlevel 1 (python install.py) else (py -3 install.py)
)
pause
