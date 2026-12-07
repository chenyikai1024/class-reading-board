@echo off
rem ============================================================
rem  早读大屏 · 启动桥接
rem  教室机（Win10 企业版 LTSC）没装 Python 也能跑：
rem  优先用同目录的「早读桥接.exe」，找不到才回退到 Python。
rem ============================================================
chcp 936 >nul 2>&1
title 早读大屏 · 本地音频桥接
cd /d "%~dp0"

set "EXE=%~dp0早读桥接.exe"
set "EXE2=%~dp0..\早读桥接.exe"

echo.
echo  ============================================
echo    早读自习激励大屏 - 本地音频桥接
echo  ============================================
echo.

if exist "%EXE%" goto use_exe
if exist "%EXE2%" (
    set "EXE=%EXE2%"
    goto use_exe
)

echo  [提示] 没找到「早读桥接.exe」，尝试用 Python 方式启动...
echo.
python --version >nul 2>&1
if errorlevel 1 goto no_python

python -c "import sounddevice, websockets, numpy" >nul 2>&1
if errorlevel 1 (
    echo  正在安装依赖（只有第一次需要，需要联网）...
    python -m pip install -r requirements.txt --quiet
    if errorlevel 1 (
        echo.
        echo  [X] 依赖安装失败（可能是教室机没联网）
        echo  请把「早读桥接.exe」拷到这台电脑，它不需要装任何东西。
        echo.
        pause
        exit /b 1
    )
)
python bridge.py --tray --calibrate 3
goto end

:no_python
echo.
echo  [X] 这台电脑上没有 Python，也找不到「早读桥接.exe」
echo.
echo  --------------------------------------------------
echo   解决办法：把「早读桥接.exe」拷到这台电脑，
echo   它不需要装 Python，双击就能用，推荐做法。
echo  --------------------------------------------------
echo.
pause
exit /b 1

:use_exe
echo  [OK] 使用免安装版「早读桥接.exe」，无需配置任何环境
echo.
echo  --------------------------------------------------
echo   会弹出一个「早读大屏 · 音频桥接」控制面板窗口。
echo   托盘右下角也有绿色麦克风图标，双击可再打开面板。
echo.
echo   面板里可以：
echo     · 打开大屏（自动打开 chenyikai1024.github.io）
echo     · 开始/停止麦克风
echo     · 重新校准底噪
echo     · 开关「开机自动启动」
echo  --------------------------------------------------
echo.
"%EXE%" --tray --calibrate 3
if errorlevel 1 (
    echo.
    echo  [X] 启动失败，请运行「早读桥接-调试.exe」看详细报错
    echo.
    pause
)

:end
echo.
echo  已停止。
pause
