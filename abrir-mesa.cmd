@echo off
setlocal
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0iniciar-mesa.ps1" %*
if errorlevel 1 (
  if "%~1"=="" pause
  exit /b 1
)
