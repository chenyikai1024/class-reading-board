#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把桥接打包成「免安装 exe」—— 教室机（Win10 企业版 LTSC）上什么都不用装。

为什么必须打包？
  教室机基本不可能装 Python：
    · Win10 LTSC 企业版不带 Microsoft Store，`python` 命令要么不存在，
      要么是那个「一点就弹商店」的假别名
    · 装依赖还要联网 pip，教室内网基本装不上
  打成 exe 后，双击就能跑，零依赖、零联网。

用法：
  python build_exe.py

产物：
  ../早读桥接.exe          无控制台窗口版（老师日常用）
  ../早读桥接-调试.exe      带控制台窗口版（排查问题用）
"""

import os
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
PROJECT = os.path.dirname(HERE)          # 项目根目录（index.html 在这）
NAME = "早读桥接"

# 需要一起打进去的网页资源（exe 旁边没有 index.html 时的兜底）
WEB_ITEMS = [
    (os.path.join(PROJECT, "index.html"), "web"),
    (os.path.join(PROJECT, "js"), "web/js"),
    (os.path.join(PROJECT, "css"), "web/css"),
    (os.path.join(PROJECT, "supabase-config.js"), "web"),
]


def build(console: bool, suffix: str):
    """跑一次 PyInstaller"""
    cmd = [
        sys.executable, "-m", "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onefile",
        "--name", NAME + suffix,
        "--distpath", os.path.join(HERE, "dist"),
        "--workpath", os.path.join(HERE, "build"),
        "--specpath", os.path.join(HERE, "build"),
        # 依赖收集
        "--collect-all", "sounddevice",     # PortAudio 的 dll 必须带上
        # 托盘图标和界面是纯 ctypes 实现，不需要 pystray / tkinter
        "--hidden-import", "winui",         # 原生 Win32 界面
        "--hidden-import", "micicon",       # 内嵌图标资源
        "--hidden-import", "websockets",
        "--hidden-import", "websockets.asyncio.server",
        # 关闭控制台窗口（除非是调试版）
    ]
    if not console:
        cmd.append("--windowed")
    else:
        cmd.append("--console")
    # 图标（可选，没有就跳过）
    icon = os.path.join(HERE, "app.ico")
    if os.path.exists(icon):
        cmd += ["--icon", icon]
    # 网页资源
    for src, dst in WEB_ITEMS:
        if os.path.exists(src):
            cmd += ["--add-data", f"{src}{os.pathsep}{dst}"]
    cmd.append(os.path.join(HERE, "bridge.py"))

    print("=" * 60)
    print(f"打包中：{NAME + suffix}（{'带控制台' if console else '无窗口'}）")
    print("=" * 60)
    r = subprocess.run(cmd)
    if r.returncode != 0:
        print("打包失败！")
        return None
    return os.path.join(HERE, "dist", NAME + suffix + ".exe")


def main():
    # 检查依赖
    for mod in ("PyInstaller", "sounddevice", "websockets", "numpy"):
        try:
            __import__(mod)
        except ImportError:
            print(f"缺少 {mod}，请先运行: pip install {mod}")
            return 1

    # 1) 无窗口版（日常用）
    p1 = build(console=False, suffix="")
    # 2) 带控制台版（排查问题用）
    p2 = build(console=True, suffix="-调试")

    if not p1:
        return 1

    # 3) 复制到项目根目录（和 index.html 并排，这样双击 exe 就能开网页）
    out1 = os.path.join(PROJECT, "早读桥接.exe")
    shutil.copy2(p1, out1)
    print(f"\n完成 → {out1}")
    if p2 and os.path.exists(p2):
        out2 = os.path.join(PROJECT, "早读桥接-调试.exe")
        shutil.copy2(p2, out2)
        print(f"完成 → {out2}")

    size = os.path.getsize(out1) / 1024 / 1024
    print(f"\n文件大小：{size:.1f} MB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
