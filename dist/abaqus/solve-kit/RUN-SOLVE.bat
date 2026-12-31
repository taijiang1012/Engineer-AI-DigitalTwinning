@echo off
setlocal EnableExtensions
cd /d "%~dp0"

echo ============================================================
echo SmartBridge Abaqus One-Click Solver (CAEN)
echo Working folder: "%CD%"
echo ============================================================

rem --- Reject running directly from inside a ZIP temp folder ---
set "CHECK_DIR=%CD%\"
if /i not "%CHECK_DIR:.zip\=%"=="%CHECK_DIR%" goto :is_temp_zip
if /i not "%CHECK_DIR:\AppData\Local\Temp\=%"=="%CHECK_DIR%" goto :is_temp_zip

rem --- Fast path: call abaqus python directly (CAEN Abaqus 2024/2025/2026) ---
where abaqus >nul 2>&1
if errorlevel 1 goto :find_abq
echo [INFO] Calling: abaqus python run_solve.py --root . --abaqus abaqus --abaqus-python
echo.
call abaqus python run_solve.py --root . --abaqus abaqus --abaqus-python
set "RC=%ERRORLEVEL%"
goto :after_run

:find_abq
set "ABQ_CMD="
for %%A in (abq2026 abq2025 abq2024 abq2023 abq2022 abq2021 abq2020 abq2019) do call :try_where %%A
if defined ABQ_CMD goto :run_abq_cmd
for %%B in ("C:\SIMULIA\Commands\abaqus.bat" "C:\SIMULIA\Commands\abq2026.bat" "C:\SIMULIA\Commands\abq2025.bat" "C:\SIMULIA\Commands\abq2024.bat" "D:\SIMULIA\Commands\abaqus.bat" "D:\SIMULIA\Commands\abq2026.bat" "D:\SIMULIA\Commands\abq2025.bat" "D:\SIMULIA\Commands\abq2024.bat") do call :try_file %%B
if defined ABQ_CMD goto :run_abq_cmd
goto :try_python

:try_where
if defined ABQ_CMD exit /b 0
where %1 >nul 2>&1
if not errorlevel 1 set "ABQ_CMD=%1"
exit /b 0

:try_file
if defined ABQ_CMD exit /b 0
if exist %1 set "ABQ_CMD=%~1"
exit /b 0

:run_abq_cmd
echo [INFO] Found Abaqus: "%ABQ_CMD%"
echo [INFO] Calling Abaqus built-in Python ...
echo.
call "%ABQ_CMD%" python run_solve.py --root . --abaqus "%ABQ_CMD%" --abaqus-python
set "RC=%ERRORLEVEL%"
goto :after_run

:try_python
where py >nul 2>&1
if errorlevel 1 goto :try_plain_python
echo [INFO] Calling: py -3 run_solve.py --root .
py -3 run_solve.py --root .
set "RC=%ERRORLEVEL%"
goto :after_run

:try_plain_python
where python >nul 2>&1
if errorlevel 1 goto :not_found
echo [INFO] Calling: python run_solve.py --root .
python run_solve.py --root .
set "RC=%ERRORLEVEL%"
goto :after_run

:is_temp_zip
echo.
echo [ERROR] Please extract the ZIP archive first before running.
echo [ERROR] Detected temp/zip path: "%CD%"
echo [ACTION] Right-click the zip file -^> Extract All to C:\temp\,
echo          then double-click RUN-SOLVE.bat inside the extracted folder.
echo.
pause
exit /b 3

:not_found
echo.
echo [ERROR] Neither abaqus nor Python 3 was found on this computer.
echo [ACTION] Open "Abaqus Command" from the Start menu, cd to this folder,
echo          and run: abaqus python run_solve.py --root . --abaqus abaqus --abaqus-python
echo.
pause
exit /b 1

:after_run
cd /d "%~dp0"
echo.
if not "%RC%"=="0" goto :done_warn
echo [DONE] Please upload the newest results-*.zip file back to SmartBridge.
echo.
pause
exit /b 0

:done_warn
echo [DONE WITH WARNINGS/ERRORS] exit code = %RC%
echo Please check run.log and upload the newest results-*.zip file.
echo.
pause
exit /b %RC%
