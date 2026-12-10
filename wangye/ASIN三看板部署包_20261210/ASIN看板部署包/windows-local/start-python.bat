@echo off
chcp 65001 >nul
cd /d "%~dp0dashboard"
echo [SIF keyword dashboard] starting on 0.0.0.0:8788 (LAN accessible) ...
python -u server.py
if errorlevel 1 (
  echo.
  echo [ERROR] service exited. Check the message above.
)
echo.
echo Press any key to close this window.
pause
