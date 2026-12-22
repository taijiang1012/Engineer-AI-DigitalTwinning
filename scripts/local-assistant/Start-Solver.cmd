@echo off
setlocal
pushd "%~dp0" || exit /b 1
set "PYTHON="
for %%P in ("%USERPROFILE%\anaconda3\python.exe" "%USERPROFILE%\miniconda3\python.exe" "%LOCALAPPDATA%\anaconda3\python.exe" "C:\ProgramData\Anaconda3\python.exe" "C:\ProgramData\Miniconda3\python.exe" "C:\Anaconda3\python.exe") do if not defined PYTHON if exist "%%~P" call :try_runtime "%%~P"
if not defined PYTHON for /f "delims=" %%P in ('where $PATH:python.exe 2^>nul ^| findstr /i /v WindowsApps') do if not defined PYTHON call :try_runtime "%%~P"
if defined PYTHON (
  "%PYTHON%" -I -B solver.py
) else (
  py -3 -I -B solver.py
)
if errorlevel 1 (
  echo Extract the entire folder and run on Windows with Python 3.9 or later.
  pause
)
popd
exit /b
:try_runtime
"%~1" -I -B -c "import sys; sys.exit(sys.version_info < (3, 9))" >nul 2>&1
if not errorlevel 1 set "PYTHON=%~1"
exit /b
