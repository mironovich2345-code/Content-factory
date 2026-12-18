@echo off
rem AI CONTENT FACTORY - master nastroyki. Zapusk: .\setup.cmd
chcp 65001 >nul
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup\setup.ps1" %*
exit /b %ERRORLEVEL%
