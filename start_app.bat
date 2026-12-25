@echo off
setlocal
cd /d "%~dp0"
title SMART STORE PRO v3

REM --- Prefer the Node runtime bundled with the installer ---
set "NODE_EXE=%~dp0runtime\node.exe"
if not exist "%NODE_EXE%" set "NODE_EXE=node.exe"
"%NODE_EXE%" --version >nul 2>nul
if errorlevel 1 (
  echo [Error] The bundled Node.js runtime is missing and Node.js is not installed.
  pause
  exit /b 1
)

REM --- فحص ما إذا كان الخادم يعمل مسبقاً على المنفذ 3003 ---
powershell -NoProfile -Command "try { $c = [System.Net.Sockets.TcpClient]::new('127.0.0.1', 3003); $c.Close(); exit 0 } catch { exit 1 }"
if errorlevel 1 (
  echo [1/2] تشغيل الخادم في الخلفية (مخفي بالكامل)...
  start "" wscript.exe "%~dp0tools\run_hidden.vbs"
  powershell -NoProfile -Command "$ok=$false; for ($i=0; $i -lt 30; $i++) { Start-Sleep -Milliseconds 150; try { $c=[System.Net.Sockets.TcpClient]::new('127.0.0.1', 3003); $c.Close(); $ok=$true; break } catch {} }; if (-not $ok) { exit 1 }"
) else (
  echo [1/2] الخادم يعمل بالفعل في الخلفية.
)

REM --- فتح واجهة التطبيق في نافذة مستقلة أنيقة ---
echo [2/2] فتح واجهة التطبيق...
start "" "chrome.exe" --app="http://localhost:3003" 2>nul || start "" "msedge.exe" --app="http://localhost:3003" 2>nul || start "" "http://localhost:3003"

REM الخروج فوراً وإغلاق النافذة السوداء ليبقى السيرفر يعمل في الخلفية بلا أي إزعاج
exit /b 0
