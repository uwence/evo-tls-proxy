@echo off
:: Disable EvoRouter TLS Proxy (auto-elevate to Administrator)
powershell -ExecutionPolicy Bypass -File "%~dp0disable.ps1"
