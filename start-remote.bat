@echo off
rem REMOTE = a GIS machine. People use the app here and approved actions run here.
rem Double-click to set up (first run only) and start the app. Keep this window open.
setlocal
cd /d "%~dp0"
title GIS AI Assist - REMOTE (GIS machine)
echo === GIS AI Assist: REMOTE (GIS machine) ===

call scripts\setup-common.cmd remote || goto :fail

if exist server\.restart del server\.restart
echo [..] Building the app...
call npm run build >nul || (echo [X] Build failed. Run "npm run build" to see why. & goto :fail)

set "PORT=4310"
for /f "tokens=1,* delims==" %%a in ('findstr /b /c:"PORT=" .env') do set "PORT=%%b"
echo [OK] Starting. The app opens at http://localhost:%PORT% in a few seconds.
echo      Keep this window open: it sends requests to the AI and runs approved actions.
start "" cmd /c "timeout /t 6 >nul & start http://localhost:%PORT%"
:run
call npm start
rem The app leaves server\.restart after installing an update (already built): start it again on the new version.
rem The open browser page reconnects by itself.
if exist server\.restart (del server\.restart & echo [OK] Update installed. Restarting the app... & goto :run)
echo.
echo The app stopped.
pause
exit /b 0

:fail
echo.
echo Setup stopped. Fix the problem above and run start-remote.bat again.
pause
exit /b 1
