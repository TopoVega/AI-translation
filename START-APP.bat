@echo off
setlocal enabledelayedexpansion
title AI Translation - Desktop App (Built-in Browser)
cd /d "%~dp0"

echo.
echo  ============================================
echo   AI Translation - Desktop App Launcher
echo   (Built-in Browser version)
echo  ============================================
echo.

REM ---- 1) Kill old services to free ports ----
echo  [1/3] Stopping old services (port 8000, 3210) ...
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":8000 " ^| findstr "LISTENING"') do taskkill /F /PID %%a >nul 2>&1
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":3210 " ^| findstr "LISTENING"') do taskkill /F /PID %%a >nul 2>&1
timeout /t 2 /nobreak >nul

REM ---- 2) Locate Electron ----
set "ELECTRON_EXE=node_modules\electron\dist\electron.exe"
if not exist "%ELECTRON_EXE%" (
  echo  [ERROR] Electron not found at %ELECTRON_EXE%
  echo  Please run "npm install" in the project folder first.
  echo.
  pause
  exit /b 1
)
echo  [2/3] Electron found.

REM ---- 3) Launch desktop app (Electron starts model server 8000 + web proxy 3210 itself) ----
echo  [3/3] Launching desktop app ...
echo        In the app, click the sidebar button "Built-in Browser".
echo.
start "" "%ELECTRON_EXE%" .
echo  ============================================
echo   Desktop app is starting. Loading model (20-40s).
echo   You may close this window.
echo  ============================================
timeout /t 3 /nobreak >nul
exit /b 0
