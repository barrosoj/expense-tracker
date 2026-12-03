@echo off
rem Opens the app on this computer (local test server at http://127.0.0.1:8080).
cd /d "%~dp0"
python local_server.py --open
pause
