@echo off
title ILT20 React Dashboard
cd /d "%~dp0..\..\frontend"
echo Starting React dashboard on http://localhost:3000 ...
echo (Backend API must be running on port 8000 - use scripts\windows\run_all.bat)
echo.
npm start
pause
