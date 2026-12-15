@echo off
rem HOST = the AI Host machine. It runs Claude Code and answers requests. No ArcGIS needed.
rem Double-click to set up (first run only) and start the AI Host. Keep this window open.
setlocal
cd /d "%~dp0"
title GIS AI Assist - HOST (AI Host)
echo === GIS AI Assist: HOST (AI Host) ===

call scripts\setup-common.cmd host || goto :fail

rem --- Claude Code command line ----------------------------------------------------------------
where claude >nul 2>&1 && goto :claude_ok
echo [..] Installing the Claude Code command line, first run only...
call npm install -g @anthropic-ai/claude-code || (echo [X] Could not install Claude Code. & goto :fail)
where claude >nul 2>&1 || (echo [X] Claude Code installed, but "claude" is not on PATH yet. Close this window and run start-host.bat again. & goto :fail)
echo.
echo Claude Code needs a one-time sign-in. A Claude session starts now:
echo   sign in when asked, then type /exit to come back here.
pause
call claude
:claude_ok
echo [OK] Claude Code found.

if exist server\.restart del server\.restart
rem --- A host may still be running without a window: offer to replace it ---------------------------
call npm run -s ai-host:status >nul 2>&1
if errorlevel 1 goto :run
echo [!] The AI Host is already running on this PC, maybe without a window.
choice /C YN /M "Stop it and start it here (a reply in progress starts over)"
if errorlevel 2 goto :stopped
call npm run -s ai-host:stop || goto :fail
:run
echo [OK] Starting the AI Host. Keep this window open.
echo      It checks for new requests every few minutes, or at once when the relay is on.
call npm run ai-host
rem The host leaves server\.restart when it has pulled new code: start it again on that code.
if exist server\.restart (del server\.restart & echo [OK] AI Host code updated. Restarting... & goto :run)
echo.
echo The AI Host stopped.
:stopped
pause
exit /b 0

:fail
echo.
echo Setup stopped. Fix the problem above and run start-host.bat again.
pause
exit /b 1
