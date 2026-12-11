@echo off
title ILT20 - Full Stack (Backend + Dashboard)
cd /d "%~dp0..\.."
echo Starting ILT20: backend http://127.0.0.1:8000 + dashboard http://localhost:3000
echo Press Ctrl+C to stop both.
echo.
npm run dev
pause
