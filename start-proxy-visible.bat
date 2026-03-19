@echo off
setlocal

title Evo TLS Proxy Visible Start
color 0A
cd /d "%~dp0"

call :GET_LISTEN_PID 443 PROXY_PID
if defined PROXY_PID (
    echo [INFO] TLS proxy already running on :443 (PID %PROXY_PID%)
) else (
    echo [START] Evo TLS Proxy visible window
    title Evo TLS Proxy (443)
    node tls-proxy.js
)

exit /b 0

:GET_LISTEN_PID
set "%~2="
for /f "tokens=5" %%P in ('netstat -ano ^| findstr /R /C:":%~1 .*LISTENING"') do (
    set "%~2=%%P"
    goto :eof
)
goto :eof
