@echo off
rem One-click start for the Proxima demo: the reader server, the console, and the browser.
rem Double-click this file. Close the two black windows to stop everything.

rem The two servers, relative to this file. If you move them later, change only these two lines.
set READER_SERVER=demo\proxima_pay\server.py
set CONSOLE_SERVER=demo\vt_console\server.py

rem always work from the project folder, wherever this file is started from
cd /d "%~dp0"

rem 1) the reader server (talks to the ESP32 + PN532 on USB and runs the detector), port 5000
netstat -ano | findstr ":5000 " | findstr "LISTENING" >nul
if %errorlevel%==0 (
    echo The reader server is already running.
) else (
    start "Proxima reader server (port 5000)" cmd /k python "%READER_SERVER%"
)

rem 2) the console (sign-in, pages, alert email), port 5100
netstat -ano | findstr ":5100 " | findstr "LISTENING" >nul
if %errorlevel%==0 (
    echo The console is already running.
) else (
    start "Proxima console (port 5100)" cmd /k python "%CONSOLE_SERVER%"
)

rem 3) give both a few seconds to start, then open the console in the browser
timeout /t 6 /nobreak >nul
start "" http://127.0.0.1:5100
echo Proxima is starting. You can close this window.
timeout /t 3 /nobreak >nul
