@echo off
rem Double-click this file to start Footprint and open it in your browser.
title Footprint
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Footprint needs Node.js 20.12 or newer. Get it from https://nodejs.org, then try again.
  pause
  exit /b 1
)

if not exist "node_modules\express" (
  echo Getting Footprint ready. This is only needed the first time.
  call npm ci --no-audit --no-fund
  if errorlevel 1 (
    echo.
    echo That did not work. Check your internet connection, then try again.
    pause
    exit /b 1
  )
)

echo Close this window to stop Footprint.
node server\index.js --open
if errorlevel 1 pause
