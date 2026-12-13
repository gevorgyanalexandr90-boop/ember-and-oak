@echo off
title Ember ^& Oak backend
cd /d "%~dp0"

rem Your private settings (password etc.) go in settings.bat, which is never uploaded to GitHub.
rem First time? Copy settings.example.bat to settings.bat and set your password there.
if exist settings.bat (call settings.bat) else (echo No settings.bat found - copy settings.example.bat to settings.bat and set ADMIN_PASSWORD. & echo.)
if not defined PORT set PORT=3010
if not defined RESTAURANT_TZ set RESTAURANT_TZ=Asia/Yerevan

where node >nul 2>nul || (echo Node.js is not installed. Get the LTS version from https://nodejs.org and run this again. & pause & exit /b 1)
echo.
echo  Website: http://localhost:%PORT%
echo  Admin:   http://localhost:%PORT%/admin
echo  (Keep this window open. Close it to stop the backend.)
echo.
rem Open the admin page in the browser 2 seconds after the server starts
start "" /min powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep 2; Start-Process http://localhost:%PORT%/admin"
node server.js
pause
