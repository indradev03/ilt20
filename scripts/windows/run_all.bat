@echo off
title ILT20 - Full Stack (Backend + React Dashboard)
cd /d "%~dp0..\.."
echo Starting ILT20 full stack...
echo   Backend API  -> http://127.0.0.1:8000
echo   Dashboard    -> http://localhost:3000
echo.
python scripts\run_all.py
pause
