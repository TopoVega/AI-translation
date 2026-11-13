@echo off
setlocal enabledelayedexpansion
title AI Translation - Restart All
cd /d "%~dp0"

echo.
echo  ============================================
echo   AI Translation - Restart and Launch
echo  ============================================
echo.

REM ---- 1) locate Node ----
set "NODE_CMD="
for /f "delims=" %%i in ('where node 2^>nul') do (
  set "NODE_CMD=%%i"
  goto node_found
)
if exist "%ProgramFiles%\nodejs\node.exe" (
  set "NODE_CMD=%ProgramFiles%\nodejs\node.exe"
  goto node_found
)
if exist "%LocalAppData%\Programs\nodejs\node.exe" (
  set "NODE_CMD=%LocalAppData%\Programs\nodejs\node.exe"
  goto node_found
)
echo  [ERROR] Node.js not found. Install from https://nodejs.org
echo.
pause
exit /b 1

:node_found
echo  [OK] Node: %NODE_CMD%

REM ---- 2) kill old processes by port ----
echo  [1/4] Stopping old services (port 8000, 3210) ...
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":8000 " ^| findstr "LISTENING"') do taskkill /F /PID %%a >nul 2>&1
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":3210 " ^| findstr "LISTENING"') do taskkill /F /PID %%a >nul 2>&1
timeout /t 2 /nobreak >nul

REM ---- 3) start MOSS model server ----
echo  [2/4] Starting MOSS model server (port 8000) ...
if not exist ".venv\Scripts\python.exe" (
  echo  [ERROR] .venv not found. Please redeploy.
  pause
  exit /b 1
)
start "MOSS Model Server" /min ".venv\Scripts\python.exe" "model\moss_api_server.py" --port 8000

REM ---- 4) start AI Ting Ji web proxy ----
echo  [3/4] Starting web proxy (port 3210) ...
start "AI Translation Web" /min "%NODE_CMD%" "web\server.js"

REM ---- 5) wait for MOSS model loaded ----
echo  [4/4] Loading MOSS model (about 20-40s), please wait ...
set /a TRIES=0
set "HEALTH_FILE=%TEMP%\ai-tingji-health.txt"
:wait_moss
curl -s http://127.0.0.1:8000/health/plain 2>nul > "%HEALTH_FILE%"
findstr /C:"READY" "%HEALTH_FILE%" >nul 2>nul
if not errorlevel 1 goto moss_ready
findstr /C:"FAILED" "%HEALTH_FILE%" >nul 2>nul
if not errorlevel 1 goto moss_failed
findstr /C:"DEGRADED" "%HEALTH_FILE%" >nul 2>nul
if not errorlevel 1 goto moss_failed
timeout /t 3 /nobreak >nul
set /a TRIES+=1
if !TRIES! geq 25 goto moss_timeout
goto wait_moss

:moss_failed
echo.
echo  [ERROR] MOSS not usable. Browser will NOT open.
echo  Check model\moss_server.log for the Traceback.
echo  Fix the problem, then run START.bat again.
pause
exit /b 1

:moss_timeout
echo  [WARN] MOSS not ready after 75s. Opening browser anyway.
goto open_browser

:moss_ready
echo  [OK] MOSS model loaded.

:open_browser
echo  [OK] Opening browser: http://localhost:3210
start "" "http://localhost:3210"
echo.
echo  ============================================
echo   All services restarted.
echo   - MOSS Model Server (minimized) = port 8000
echo   - AI Translation Web  (minimized) = port 3210
echo   Close those windows to stop services.
echo  ============================================
echo.
timeout /t 5 /nobreak >nul
exit /b 0
