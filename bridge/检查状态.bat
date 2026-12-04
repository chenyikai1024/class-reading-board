@echo off
rem ============================================================
rem  早读大屏 · 状态体检
rem ============================================================
chcp 936 >nul 2>&1
title 早读大屏 · 状态体检
cd /d "%~dp0"

set "EXE=%~dp0早读桥接.exe"
set "EXE2=%~dp0..\早读桥接.exe"

if exist "%EXE%" (
    "%EXE%" --check
    goto end
)
if exist "%EXE2%" (
    "%EXE2%" --check
    goto end
)

python bridge.py --check
if errorlevel 1 (
    echo.
    echo  [X] 检查器运行失败，可能缺少 Python
    echo  也可以运行「早读桥接-调试.exe」查看详细报错
    echo.
    pause
)

:end
echo.
pause
