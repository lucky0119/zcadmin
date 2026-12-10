@echo off
chcp 65001 >nul
cd /d "%~dp0"
title ASIN Dashboard Center

rem Detect first non-loopback IPv4 for LAN access hint.
set "LANIP="
for /f "delims=" %%i in ('powershell -NoProfile -Command "(Get-NetIPAddress -AddressFamily IPv4 ^| Where-Object {$_.IPAddress -ne '127.0.0.1' -and $_.PrefixOrigin -ne 'WellKnown'} ^| Select-Object -First 1).IPAddress" 2^>nul') do set "LANIP=%%i"
if not defined LANIP set "LANIP=YOUR-LAN-IP"

echo ============================================
echo  ASIN Dashboard Center - Unified Launcher
echo  [1] ASIN Weekly Monitor   http://127.0.0.1:8787/
echo  [2] SIF Keyword Trends    http://127.0.0.1:8788/
echo  [3] Profit Calc           http://127.0.0.1:8790/
echo  Local Portal: http://127.0.0.1:8787/home.html
echo  LAN   Portal: http://%LANIP%:8787/home.html
echo ============================================
echo.
where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js 18+ not found. Install from https://nodejs.org
  pause
  exit /b 1
)
where python >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Python 3 not found. Install from https://www.python.org
  pause
  exit /b 1
)

rem Use a space-free path for the dedicated Chrome profile.
set "PROFILE=C:\sif-chrome-profile"
set "CDPPORT=9222"
set "SIFURL=https://www.sif.com/timemachine-traffic?country=US"

rem Locate an available Chrome installation.
set "CHROME="
if exist "C:\Program Files\Google\Chrome\Application\chrome.exe" set "CHROME=C:\Program Files\Google\Chrome\Application\chrome.exe"
if not defined CHROME if exist "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe" set "CHROME=C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"
if not defined CHROME if exist "D:\Program Files\Chrome\chrome.exe" set "CHROME=D:\Program Files\Chrome\chrome.exe"
if not defined CHROME if exist "D:\Program Files (x86)\Chrome\chrome.exe" set "CHROME=D:\Program Files (x86)\Chrome\chrome.exe"
if not defined CHROME (
  for /f "delims=" %%i in ('where chrome 2^>nul') do if not defined CHROME set "CHROME=%%i"
)

if not defined CHROME (
  echo [WARN] Chrome not found. Dashboard A realtime fetch unavailable.
  echo        Dashboard B will still work.
  echo.
  goto start_services
)

echo [1/4] Checking Chrome debug port %CDPPORT% ...
curl -fs --max-time 2 http://127.0.0.1:%CDPPORT%/json/version >nul 2>nul
if not errorlevel 1 goto chrome_ready

echo [2/4] Starting dedicated Chrome (separate user profile)...

rem Only kill Chrome instances whose command line contains sif-chrome-profile.
set "KILLED=0"
for /f "tokens=2 delims=," %%p in ('tasklist /fi "imagename eq chrome.exe" /fo csv /nh 2^>nul') do (
  for /f "delims=" %%c in ('powershell -NoProfile -Command "(Get-CimInstance Win32_Process -Filter \"ProcessId=%%~p\").CommandLine" 2^>nul') do (
    echo %%c | findstr /i "sif-chrome-profile" >nul && (
      taskkill /PID %%~p /F >nul 2>nul
      set "KILLED=1"
    )
  )
)
if "%KILLED%"=="1" (
  echo        Closed old dedicated Chrome instances
  if exist "%PROFILE%\SingletonLock" del /f /q "%PROFILE%\SingletonLock" >nul 2>nul
  timeout /t 2 /nobreak >nul
)

start "" "%CHROME%" --remote-debugging-port=%CDPPORT% --user-data-dir="%PROFILE%" --no-first-run --no-default-browser-check --new-window --disable-renderer-backgrounding --disable-backgrounding-occluded-windows "%SIFURL%"

rem Wait for debug port, up to 20 seconds.
set /a WAIT=0
:wait_cdp
timeout /t 2 /nobreak >nul
curl -fs --max-time 2 http://127.0.0.1:%CDPPORT%/json/version >nul 2>nul
if not errorlevel 1 goto chrome_ready
set /a WAIT+=2
if %WAIT% lss 20 goto wait_cdp
echo [WARN] Chrome debug port %CDPPORT% did not start.
echo        Likely cause: Chrome with this profile is already running normally.
echo        Close all Chrome windows and run this script again.
echo.

:chrome_ready
echo [2/4] Chrome debug port ready
echo        Login SIF in the opened Chrome window if prompted

:start_services
echo.
echo [3/4] Starting dashboard services...

rem Always use curl -f: without it, HTTP 404 returns success code 0.
set "NODE_OK=0"
curl -fs --max-time 2 http://127.0.0.1:8787/home.html >nul 2>nul
if not errorlevel 1 set "NODE_OK=1"
if "%NODE_OK%"=="1" (
  echo        Dashboard A already up to date, skipped
) else (
  echo        Starting Dashboard A, replacing old instance...
  for /f "tokens=5" %%p in ('netstat -ano ^| findstr ":8787" ^| findstr "LISTENING"') do taskkill /PID %%p /F >nul 2>nul
  start "ASIN-Monitor-Node" /min cmd /k "node server.js"
)

set "PY_OK=0"
curl -fs --max-time 2 http://127.0.0.1:8788/api/status >nul 2>nul
if not errorlevel 1 set "PY_OK=1"
if "%PY_OK%"=="1" (
  echo        Dashboard B already running, skipped
) else (
  echo        Starting Dashboard B...
  for /f "tokens=5" %%p in ('netstat -ano ^| findstr ":8788" ^| findstr "LISTENING"') do taskkill /PID %%p /F >nul 2>nul
  start "ASIN-Trend-Python" /min "%~dp0start-python.bat"
)

set "PROFIT_OK=0"
curl -fs --max-time 2 http://127.0.0.1:8790/home.html >nul 2>nul
if not errorlevel 1 set "PROFIT_OK=1"
if "%PROFIT_OK%"=="1" (
  echo        Dashboard C already running, skipped
) else (
  echo        Starting Dashboard C (Profit Calc)...
  for /f "tokens=5" %%p in ('netstat -ano ^| findstr ":8790" ^| findstr "LISTENING"') do taskkill /PID %%p /F >nul 2>nul
  start "ASIN-Profit" /min "%~dp0profit\start-profit.bat"
)

rem Ensure Windows Firewall allows LAN access on all dashboard ports.
rem This only succeeds when running elevated (desktop "start" shortcut is pre-authorized).
netsh advfirewall firewall add rule name="ASIN Dashboard 8787" dir=in action=allow protocol=TCP localport=8787 >nul 2>nul
netsh advfirewall firewall add rule name="ASIN Dashboard 8788" dir=in action=allow protocol=TCP localport=8788 >nul 2>nul
netsh advfirewall firewall add rule name="ASIN Dashboard 8790" dir=in action=allow protocol=TCP localport=8790 >nul 2>nul

rem Wait until all services are ready.
set /a WAIT=0
:wait_services
curl -fs --max-time 2 http://127.0.0.1:8787/home.html >nul 2>nul
if errorlevel 1 goto wait_more
curl -fs --max-time 2 http://127.0.0.1:8788/api/status >nul 2>nul
if errorlevel 1 goto wait_more
curl -fs --max-time 2 http://127.0.0.1:8790/home.html >nul 2>nul
if errorlevel 1 goto wait_more
goto services_ready
:wait_more
set /a WAIT+=2
if %WAIT% lss 20 (
  timeout /t 2 /nobreak >nul
  goto wait_services
)
echo [WARN] Some services are not ready. Check the minimized service windows.

:services_ready
echo [4/4] Dashboards ready, opening unified portal...
echo.
echo ============================================
echo  Local: http://127.0.0.1:8787/home.html
echo  LAN:   http://%LANIP%:8787/home.html
echo  Close the minimized service windows to stop them.
echo ============================================
start "" http://127.0.0.1:8787/home.html
echo.
echo Press any key to close this window (services keep running).
pause >nul
