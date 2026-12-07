@echo off
chcp 65001 >nul
title 创建桌面快捷方式 · 早读大屏桥接
cd /d "%~dp0"

echo.
echo   ============================================
echo      早读大屏桥接 · 创建桌面快捷方式
echo   ============================================
echo.

set "LINK=%USERPROFILE%\Desktop\早读大屏桥接.lnk"
if not exist "%USERPROFILE%\Desktop" (
  if exist "%USERPROFILE%\OneDrive\Desktop" set "LINK=%USERPROFILE%\OneDrive\Desktop\早读大屏桥接.lnk"
)

if exist "早读桥接.exe" (
  set "TARGET=%~dp0早读桥接.exe"
  set "ARGS=--tray --silent --calibrate 3"
) else (
  set "TARGET=pythonw.exe"
  set "ARGS="%~dp0bridge\bridge.py" --tray --silent --calibrate 3"
)

powershell -NoProfile -Command ^
  "$s=New-Object -ComObject WScript.Shell;" ^
  "$l=$s.CreateShortcut('%LINK%');" ^
  "$l.TargetPath='%TARGET%';" ^
  "$l.Arguments='%ARGS%';" ^
  "$l.WorkingDirectory='%~dp0';" ^
  "$l.Description='早读大屏 · 音频桥接';" ^
  "$l.Save()"

if exist "%LINK%" (
  echo   [OK] 桌面快捷方式已创建：
  echo        %LINK%
  echo.
  echo   以后双击桌面上的「早读大屏桥接」就能启动。
) else (
  echo   [!] 创建失败，请检查桌面路径或权限。
)

echo.
pause
