@echo off
setlocal
set "HERE=%~dp0"
pushd "%HERE%" 2>nul
if errorlevel 1 (
  echo CueControl cannot open its own folder: %HERE%
  echo Copy the unzipped CueControl folder to a local drive, for example C:\CueControl, and try again.
  pause
  exit /b 1
)
echo ==============================================
echo   CUECONTROL  ^|  UPSTAGE SYSTEMS
echo ==============================================
if not exist "package.json" goto notunzipped
if not exist "src\server.js" goto notunzipped
goto haveit
:notunzipped
echo This file is not inside the full CueControl folder, so it cannot start.
echo.
echo   Right-click the zip, choose Extract All, and open the new folder.
echo   Run Start-CueControl.bat from inside that folder, not from inside the zip
echo   and not copied somewhere else.
echo.
echo Current folder: %CD%
pause
exit /b 1
:haveit
where node >nul 2>nul
if errorlevel 1 (
  echo CueControl needs Node.js 22 or newer, and it is not installed on this computer.
  echo Install the LTS version from https://nodejs.org, then run this file again.
  pause
  exit /b 1
)
for /f %%v in ('node -p "process.versions.node.split('.')[0]"') do set NODEMAJOR=%%v
if %NODEMAJOR% LSS 22 (
  echo CueControl needs Node.js 22 or newer. This computer has Node.js %NODEMAJOR%.
  echo Install the current LTS version from https://nodejs.org, then run this file again.
  pause
  exit /b 1
)
if not exist "node_modules" (
  echo First start: installing the parts CueControl needs. This needs internet once.
  call npm install --omit=dev --prefix "%CD%"
  if errorlevel 1 (
    echo Install failed. Check the internet connection and try again.
    pause
    exit /b 1
  )
)
if "%PORT%"=="" set PORT=3000
echo Starting CueControl. Close this window to stop it.
start "" /min cmd /c "timeout /t 3 /nobreak >nul & start http://localhost:%PORT%"
node src\server.js
pause
