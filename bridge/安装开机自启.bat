@echo off
rem ============================================================
rem  早读大屏 · 一键安装「开机自动运行」
rem  教室机没装 Python 也能用：优先调用「早读桥接.exe」
rem ============================================================
chcp 936 >nul 2>&1
title 早读大屏 · 开机自启安装
cd /d "%~dp0"

set "EXE=%~dp0早读桥接.exe"
set "EXE2=%~dp0..\早读桥接.exe"

echo.
echo  ============================================
echo    一键安装「开机自动运行」
echo  ============================================
echo.
echo  装完之后：
echo    - 每次开机，桥接在后台自动启动（没有黑窗口）
echo    - 托盘右下角出现一个绿色麦克风图标
echo    - 老师什么都不用管，直接打开网页就能用
echo.
echo  以后要关闭：托盘图标右键 -> 开机自动启动
echo.
echo  -------------------------------------------
echo.

if exist "%EXE%" goto use_exe
if exist "%EXE2%" (
    set "EXE=%EXE2%"
    goto use_exe
)

echo  [提示] 没找到「早读桥接.exe」，尝试用 Python 方式安装...
echo.
python --version >nul 2>&1
if errorlevel 1 goto no_python

python -c "import sounddevice, websockets, numpy" >nul 2>&1
if errorlevel 1 (
    echo  正在安装依赖（只有第一次需要，需要联网）...
    python -m pip install -r requirements.txt --quiet
    if errorlevel 1 (
        echo  [X] 依赖安装失败，请手动运行: pip install -r requirements.txt
        pause
        exit /b 1
    )
)
python bridge.py --install-autostart
if errorlevel 1 (
    echo  [X] 注册失败
    pause
    exit /b 1
)
goto done

:no_python
echo.
echo  [X] 这台电脑上没有 Python，也找不到「早读桥接.exe」
echo.
echo  没关系：请把「早读桥接.exe」拷到这台电脑，
echo  双击它会自动开启开机自启，并弹出设置面板。
echo.
pause
exit /b 1

:use_exe
echo  [OK] 使用免安装版「早读桥接.exe」
echo.
echo  [1/2] 注册开机自启...
echo.
"%EXE%" --install-autostart
if errorlevel 1 (
    echo  [X] 注册失败
    pause
    exit /b 1
)

echo  [2/2] 启动一次看看效果...
echo.
"%EXE%" --tray --calibrate 3

:done
echo.
echo  ============================================
echo    装好了！开机自动运行，不用再操心了
echo  ============================================
echo.
pause
