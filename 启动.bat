@echo off
cd /d %~dp0
where node >nul 2>nul
if errorlevel 1 (
  echo 没找到 Node.js，请先到 https://nodejs.org 安装 LTS 版后再双击本文件。
  pause
  exit /b
)
node server.js
pause
