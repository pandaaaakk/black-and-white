@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
    echo Install Node.js LTS and reopen this launcher.
    pause
    exit /b 1
)
if not exist "server\node_modules\ws\package.json" (
    call npm.cmd --prefix server ci
    if errorlevel 1 (
        pause
        exit /b 1
    )
)
node server\src\index.js --lan --open %*
if errorlevel 1 pause
