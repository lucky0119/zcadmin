@echo off
cd /d "%~dp0"
echo [Profit Dashboard] http://0.0.0.0:8790/home.html
python -u server.py
echo.
echo [service exited] press any key to close...
pause >nul
