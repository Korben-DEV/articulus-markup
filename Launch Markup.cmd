@echo off
setlocal
chcp 65001 >nul
where node.exe >nul 2>nul
if not errorlevel 1 goto start
if exist "C:\Programs\nodejs\node.exe" goto local
echo Node.js 24 was not found.
pause
exit /b 1
:start
node.exe "%~dp0app\server.mjs" --open
goto done
:local
"C:\Programs\nodejs\node.exe" "%~dp0app\server.mjs" --open
:done
if errorlevel 1 pause

