@echo off
:: Enable EvoRouter TLS Proxy (auto-elevate to Administrator)
powershell -ExecutionPolicy Bypass -File "%~dp0enable.ps1"
