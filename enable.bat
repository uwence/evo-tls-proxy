@echo off
:: Enable EvoRouter TLS Proxy (auto-elevate to Administrator)
powershell -ExecutionPolicy Bypass -File "%~dp0enable.ps1"
if errorlevel 1 exit /b %errorlevel%

if exist "%~dp0start-proxy-visible.bat" (
    start "" "%~dp0start-proxy-visible.bat"
)
