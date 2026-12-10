@echo off
chcp 65001 >nul
title Allow LAN Access - Run as Administrator
echo ============================================
echo  Allow dashboard ports 8787 / 8788 / 8790 through Windows Firewall
echo  IMPORTANT: Right-click this file and "Run as administrator"
echo ============================================
echo.

net session >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Administrator rights required.
  echo         Right-click this file -^> Run as administrator.
  echo.
  pause
  exit /b 1
)

echo Adding firewall inbound rules...
netsh advfirewall firewall delete rule name="ASIN Dashboard 8787" >nul 2>&1
netsh advfirewall firewall delete rule name="ASIN Dashboard 8788" >nul 2>&1
netsh advfirewall firewall delete rule name="ASIN Dashboard 8790" >nul 2>&1
netsh advfirewall firewall add rule name="ASIN Dashboard 8787" dir=in action=allow protocol=TCP localport=8787
netsh advfirewall firewall add rule name="ASIN Dashboard 8788" dir=in action=allow protocol=TCP localport=8788
netsh advfirewall firewall add rule name="ASIN Dashboard 8790" dir=in action=allow protocol=TCP localport=8790
echo.
echo ============================================
echo  Done. Other devices on the same LAN can now open:
echo  http://YOUR-LAN-IP:8787/home.html
echo ============================================
echo.
echo Press any key to close.
pause >nul
