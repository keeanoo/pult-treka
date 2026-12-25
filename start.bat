@echo off
cd /d "%~dp0"
start "" http://127.0.0.1:8795/
python server.py data 8795
pause
