@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul
title AI带你看视频 - 局域网 / 远程客户端
cd /d "%~dp0"

echo.
echo  ============================================
echo   AI带你看视频 - LAN / Tailscale 模式
echo  ============================================
echo.

if "%AI_TINGJI_TOKEN%"=="" (
  echo  [ERROR] 未设置 AI_TINGJI_TOKEN。
  echo  请先在当前命令行设置一个长随机令牌，例如：
  echo    set AI_TINGJI_TOKEN=请替换为随机长字符串
  echo  然后重新运行本脚本。
  echo.
  pause
  exit /b 1
)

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
echo  [ERROR] 未找到 Node.js。
pause
exit /b 1

:node_found
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":3210 " ^| findstr "LISTENING"') do taskkill /F /PID %%a >nul 2>&1
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":8000 " ^| findstr "LISTENING"') do taskkill /F /PID %%a >nul 2>&1

echo  [1/3] 启动本机模型服务（127.0.0.1:8000）...
if not exist ".venv\Scripts\python.exe" (
  echo  [ERROR] .venv 不存在。
  pause
  exit /b 1
)
start "MOSS Model Server" /min ".venv\Scripts\python.exe" "model\moss_api_server.py" --port 8000

echo  [2/3] 启动局域网 Web 服务（0.0.0.0:3210）...
set "HOST=0.0.0.0"
set "PUBLIC_HOST=%COMPUTERNAME%"
start "AI带你看视频 Web LAN" /min "%NODE_CMD%" "web\server.js"

echo  [3/3] 访问方式：
echo  - 家庭局域网：在手机打开 http://电脑局域网IP:3210
 echo  - Tailscale：在手机打开 http://电脑TailscaleIP:3210
 echo  - 首次打开后，在设置中填写相同的代理访问令牌
 echo.
echo  [WARN] 不要把 3210 端口直接暴露到公网；外网请使用 Tailscale 或 HTTPS 隧道。
echo.
pause
