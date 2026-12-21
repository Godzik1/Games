@echo off
cd /d "%~dp0"
start "" http://localhost:8001
python server.py 8001 --local
pause
