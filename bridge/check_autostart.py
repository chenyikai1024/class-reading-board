#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
开机自启状态体检 —— 老师随时能确认「到底有没有装成功」。

用法：
  python check_autostart.py
  早读桥接.exe --check          （免安装版，效果一样）

检查项：
  1. 开机自启注册表项在不在
  2. 指向的程序还在不在（重装 Python / 挪了文件夹后可能失效）
  3. 桥接现在有没有在跑（端口通不通）
  4. 麦克风设备认不认得
  5. 最近一次启动日志

设计目标：老师不用懂技术，双击一下就知道一切正常。
"""

import os
import socket
import sys

try:
    import winreg
except ImportError:
    winreg = None

IS_FROZEN = getattr(sys, "frozen", False)

# 源码模式：日志在 bridge/ 下；打包模式：日志在 exe 旁边
ROOT = (os.path.dirname(os.path.abspath(sys.executable)) if IS_FROZEN
        else os.path.dirname(os.path.abspath(__file__)))
LOG_PATH = os.path.join(ROOT, "bridge.log")
AUTOSTART_NAME = "EzdBridgeAudio"
RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"

OK = "[OK]"
BAD = "[X]"
WARN = "[!]"

_lines = []


def line(mark, text):
    _lines.append(f"  {mark} {text}")


def check_autostart():
    """检查注册表里的开机自启项"""
    if winreg is None:
        line(WARN, "非 Windows 系统，跳过")
        return None
    try:
        key = winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY)
        try:
            cmd = winreg.QueryValueEx(key, AUTOSTART_NAME)[0]
        except FileNotFoundError:
            line(BAD, "开机自启：未开启")
            line("     ", "→ 双击「安装开机自启.bat」即可开启")
            winreg.CloseKey(key)
            return None
        winreg.CloseKey(key)
    except Exception as e:
        line(WARN, f"读取注册表失败: {e}")
        return None

    line(OK, "开机自启：已开启")

    # 拆出被指向的可执行文件路径，检查还在不在
    try:
        parts = cmd.split('"')
        exe = parts[1] if len(parts) > 1 else ""
        script = parts[3] if len(parts) > 3 else ""
    except Exception:
        exe = script = ""

    if exe and not os.path.exists(exe):
        line(BAD, f"程序路径失效：{exe}")
        line("     ", "→ 文件被移动过，重新运行一次「安装开机自启.bat」")
        return cmd
    if exe:
        line(OK, f"程序：{os.path.basename(exe)}")

    if script and not os.path.exists(script):
        line(BAD, f"桥接脚本丢失：{script}")
        return cmd
    if script:
        line(OK, "桥接脚本：正常")

    return cmd


def _port_open(port):
    s = socket.socket()
    s.settimeout(1.2)
    try:
        s.connect(("127.0.0.1", port))
        return True
    except Exception:
        return False
    finally:
        try:
            s.close()
        except Exception:
            pass


def check_running():
    """检查桥接现在在不在跑"""
    if _port_open(8765):
        line(OK, "桥接服务：正在运行（端口 8765 通）")
    else:
        line(WARN, "桥接服务：没在运行")
        line("     ", "→ 双击「启动桥接.bat」，或重新开机让它自启")

    if _port_open(8766):
        line(OK, "本地网页：可访问 → http://127.0.0.1:8766/index.html")
    else:
        line(WARN, "本地网页：没开")
        line("     ", "→ 双击「启动桥接.bat」")


def check_devices():
    """检查麦克风设备"""
    try:
        import sounddevice as sd
        devs = []
        for i, d in enumerate(sd.query_devices()):
            if d.get("max_input_channels", 0) > 0:
                devs.append((i, d.get("name", f"设备 {i}")))
        if not devs:
            line(BAD, "没有找到任何麦克风输入设备")
            line("     ", "→ 检查麦克风是否插好，或在系统声音设置里设为默认")
            return
        for i, name in devs:
            line(OK, f"麦克风 #{i} {name}")
    except ImportError:
        line(WARN, "缺少 sounddevice，跳过设备检查")
    except Exception as e:
        line(WARN, f"读取设备失败: {e}")


def show_log():
    """显示最近一次启动日志"""
    if not os.path.exists(LOG_PATH):
        line(WARN, "还没有日志（桥接还没跑过）")
        return
    try:
        with open(LOG_PATH, "r", encoding="utf-8") as f:
            lines = [l.rstrip() for l in f if l.strip()]
    except Exception:
        return
    if not lines:
        return
    line(OK, f"最近日志（{os.path.basename(LOG_PATH)}）:")
    for l in lines[-6:]:
        _lines.append(f"       {l}")


def build_report():
    _lines.clear()
    _lines.append("=" * 56)
    _lines.append("  早读大屏 · 开机自启体检")
    _lines.append("=" * 56)
    _lines.append("")
    _lines.append("【开机自启】")
    check_autostart()
    _lines.append("")
    _lines.append("【当前状态】")
    check_running()
    _lines.append("")
    _lines.append("【麦克风】")
    check_devices()
    _lines.append("")
    _lines.append("【日志】")
    show_log()
    _lines.append("")
    _lines.append("=" * 56)
    return "\n".join(_lines)


def main():
    report = build_report()
    print(report)
    try:
        import ctypes
        ctypes.windll.user32.MessageBoxW(None, report, "早读大屏 · 状态体检", 0x40)
    except Exception:
        pass
    try:
        input("\n按回车键关闭...")
    except Exception:
        pass
    print()


if __name__ == "__main__":
    main()
