@echo off
rem Shared setup for start-remote.bat and start-host.bat. Safe to run again: each step is skipped when already done.
rem Exits with errorlevel 1 on a problem the person has to fix.

rem --- Node.js 22.9+ ---------------------------------------------------------------------------
where node >nul 2>&1 || (echo [X] Node.js is not installed. Install the LTS version from https://nodejs.org and run this again. & exit /b 1)
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=9)?0:1)" || (echo [X] Node.js 22.9 or newer is needed. Update it from https://nodejs.org and run this again. & exit /b 1)

rem --- Packages --------------------------------------------------------------------------------
if not exist node_modules\ (
  echo [..] Installing packages, first run only...
  call npm install || (echo [X] npm install failed. & exit /b 1)
)

rem --- .env ------------------------------------------------------------------------------------
if not exist .env (
  copy /y .env.example .env >nul
  powershell -NoProfile -Command "(Get-Content .env) -replace '^GIS_MACHINE_ID=.*','GIS_MACHINE_ID=%COMPUTERNAME%' -replace '^GIS_USER=.*','GIS_USER=%USERNAME%' | Set-Content .env -Encoding ascii"
  echo [OK] Created .env for machine %COMPUTERNAME%, user %USERNAME%. Edit it later if you need other values.
)

rem --- Git: always called by full path. GIS_AI_GIT in .env overrides the default. ----------------
set "GIT=C:\Apps\PortableGit\bin\git.exe"
for /f "tokens=1,* delims==" %%a in ('findstr /b /c:"GIS_AI_GIT=" .env') do set "GIT=%%b"
if not exist "%GIT%" (echo [X] Git was not found at "%GIT%". Install PortableGit there, or set GIS_AI_GIT in .env to the full path of git.exe. & exit /b 1)
echo [OK] Using Git at %GIT%

rem --- Shared data repo (private) --------------------------------------------------------------
set "DATA_REPO="
for /f "tokens=1,* delims==" %%a in ('findstr /b /c:"GIS_AI_DATA_REPO=" .env') do set "DATA_REPO=%%b"

if exist data\.git\ goto :data_ready

if not defined DATA_REPO (
  echo.
  echo The shared data needs a PRIVATE GitHub repo, the same one on the host and every GIS machine.
  echo Create an empty private repo on github.com first if you have not, then paste its URL.
  set /p "DATA_REPO=Data repo URL (e.g. https://github.com/you/gis-ai-data.git): "
)
if not defined DATA_REPO (echo [X] No data repo URL given. & exit /b 1)
findstr /b /c:"GIS_AI_DATA_REPO=" .env >nul || (echo.>>.env & echo GIS_AI_DATA_REPO=%DATA_REPO%>>.env)

if exist data\ (
  set "OLD=data-old-%RANDOM%"
  call ren data %%OLD%%
  call echo [OK] Moved the existing local data folder to %%OLD%% so the shared repo can be cloned.
)
echo [..] Cloning the shared data repo. Sign in to GitHub if a window asks...
"%GIT%" clone "%DATA_REPO%" data || (echo [X] Could not clone %DATA_REPO%. Check the URL and that this GitHub account can open it. & exit /b 1)

:data_ready
rem An empty repo has no commits yet: the first machine to get here creates the first one.
"%GIT%" -C data rev-parse --verify HEAD >nul 2>&1 && goto :data_ok
echo [..] The data repo is empty; creating its first commit...
"%GIT%" -C data checkout -q -B main
echo Shared GIS AI Assist data. Written by the app; do not edit by hand.> data\README.md
"%GIT%" -C data add -A
"%GIT%" -C data -c user.name="GIS AI Assist (%COMPUTERNAME%)" -c user.email=gis-ai-assist@localhost commit -q -m "Start shared data" || (echo [X] Could not create the first commit in data. & exit /b 1)
"%GIT%" -C data push -u origin main || (echo [X] Could not push to the data repo. Check that this GitHub account can write to it. & exit /b 1)

:data_ok
"%GIT%" -C data rev-parse --abbrev-ref --symbolic-full-name @{u} >nul 2>&1 || (
  "%GIT%" -C data push -u origin HEAD >nul 2>&1 || (echo [X] The data repo has no upstream branch and pushing failed. & exit /b 1)
)
echo [OK] Shared data repo ready.
exit /b 0
