@echo off
rem ============================================================
rem  早读大屏 · 卸载开机自启
rem ============================================================
chcp 936 >nul 2>&1
title 早读大屏 · 卸载开机自启
cd /d "%~dp0"

set "EXE=%~dp0早读桥接.exe"
set "EXE2=%~dp0..\早读桥接.exe"

echo.
echo  正在关闭开机自启...
echo.

if exist "%EXE%" (
    "%EXE%" --uninstall-autostart
    goto done
)
if exist "%EXE2%" (
    "%EXE2%" --uninstall-autostart
    goto done
)

python bridge.py --uninstall-autostart

:done
echo.
echo  搞定了。开机不会再自动启动了。
echo  需要的时候双击「早读桥接.exe」就行。
echo.
pause
