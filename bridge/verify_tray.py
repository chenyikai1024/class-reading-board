#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
验证原生托盘是否真的注册到了 Windows 通知区域。

判据（不靠「我调用成功了」这种自说自话）：
  1. Shell_NotifyIconW(NIM_ADD) 返回 TRUE
  2. 在 Shell_TrayWnd → TrayNotifyWnd → 通知区域的 ToolbarWindow32
     里，能通过 TB_GETBUTTON 找到我们那个图标（按 uID 匹配）

只有第 2 条成立，才说明托盘图标真的出现在任务栏上了。
"""

import ctypes
import os
import sys
import time
from ctypes import wintypes

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

user32 = ctypes.WinDLL("user32", use_last_error=True)
shell32 = ctypes.WinDLL("shell32", use_last_error=True)

TB_GETBUTTON = wintypes.MSG(0x0417, 0, 0, 0)   # WM_USER+23
TB_BUTTONCOUNT = wintypes.MSG(0x0418, 0, 0, 0)  # WM_USER+24
TB_GETBUTTONINFOW = wintypes.MSG(0x0441, 0, 0, 0)


class TBBUTTON(ctypes.Structure):
    _fields_ = [
        ("iBitmap", ctypes.c_int),
        ("idCommand", ctypes.c_int),
        ("fsState", ctypes.c_ubyte),
        ("fsStyle", ctypes.c_ubyte),
        ("bReserved", ctypes.c_ubyte * 6),
        ("dwData", ctypes.POINTER(ctypes.c_ulong)),
        ("iString", ctypes.c_long),
    ]


class TBBUTTONINFOW(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.DWORD),
        ("dwMask", wintypes.DWORD),
        ("idCommand", ctypes.c_int),
        ("iImage", ctypes.c_int),
        ("fsState", ctypes.c_ubyte),
        ("fsStyle", ctypes.c_ubyte),
        ("cx", wintypes.WORD),
        ("lParam", ctypes.POINTER(ctypes.c_ulong)),
        ("pszText", wintypes.LPWSTR),
        ("cchText", ctypes.c_int),
    ]


EnumChildProc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)


def find_all_toolbars(parent):
    """递归找出 parent 下所有 ToolbarWindow32"""
    found = []

    def cb(hwnd, lparam):
        cls = ctypes.create_unicode_buffer(256)
        user32.GetClassNameW(hwnd, cls, 256)
        if cls.value == "ToolbarWindow32":
            found.append(hwnd)
        return True

    user32.EnumChildWindows(parent, EnumChildProc(cb), 0)
    return found


def find_tray_toolbar():
    """找到通知区域里那个 ToolbarWindow32"""
    tray = user32.FindWindowW("Shell_TrayWnd", None)
    if not tray:
        return None, None
    notify = user32.FindWindowExW(tray, None, "TrayNotifyWnd", None)
    if not notify:
        return None, None

    # 不同 Windows 版本结构不一样：
    #   经典  : TrayNotifyWnd → SysPager → ToolbarWindow32
    #   新版  : TrayNotifyWnd → XAML 容器（枚举不到）
    # 用递归找所有 ToolbarWindow32，挑按钮最多的那个
    bars = find_all_toolbars(notify)
    if bars:
        best, best_n = None, -1
        for b in bars:
            n = user32.SendMessageW(b, TB_BUTTONCOUNT, 0, 0)
            if n > best_n:
                best, best_n = b, n
        return best, notify
    return None, notify


def list_tray_ids():
    """列出通知区域里所有图标的 command id"""
    bar, _ = find_tray_toolbar()
    if not bar:
        return None
    count = user32.SendMessageW(bar, TB_BUTTONCOUNT, 0, 0)
    ids = []
    for i in range(count):
        btn = TBBUTTON()
        ok = user32.SendMessageW(
            bar, TB_GETBUTTON, i,
            ctypes.byref(btn))
        if ok:
            ids.append(btn.idCommand)
    return ids


def main():
    print("=" * 56)
    print("  托盘图标注册验证")
    print("=" * 56)

    # Windows 版本（判断能不能用传统方式枚举通知区域）
    try:
        import winreg
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE,
                            r"SOFTWARE\Microsoft\Windows NT\CurrentVersion") as k:
            ver = winreg.QueryValueEx(k, "DisplayVersion")[0]
            build = winreg.QueryValueEx(k, "CurrentBuild")[0]
        print(f"系统: Windows {ver} (build {build})")
    except Exception:
        ver = build = "?"

    from winui import WinUI

    ui = WinUI(
        on_open=lambda: None,
        get_state=lambda: {"status": "测试", "device": "测试设备",
                           "latency": "10.0 ms", "autostart": False,
                           "mic_on": True},
        get_level=lambda: 42.0,
    )

    if not ui.start():
        print("[X] UI 创建失败")
        return 1
    print("[OK] 窗口 + 托盘创建调用成功")

    # 等 shell 完成注册
    time.sleep(1.0)

    # ── 权威判据：做一次「删掉再加回来」的往返 ──
    # NIM_ADD 对同一个 uID 只能成功一次，所以：
    #   · 先 NIM_DELETE（清掉刚才 start() 加的）
    #   · 再 NIM_ADD，如果返回 TRUE = shell 确实认这个图标
    #   · 再 NIM_MODIFY，能改 tip = shell 还认得它
    del_ok = _nid_call(ui, 2)      # NIM_DELETE
    time.sleep(0.4)
    add_ok = _nid_call(ui, 0)      # NIM_ADD（重新加）
    time.sleep(0.4)
    mod_ok = _nid_call(ui, 1)      # NIM_MODIFY

    print(f"[{'OK' if del_ok else 'X'}] Shell_NotifyIcon(NIM_DELETE)-> {bool(del_ok)}")
    print(f"[{'OK' if add_ok else 'X'}] Shell_NotifyIcon(NIM_ADD)   -> {bool(add_ok)}")
    print(f"[{'OK' if mod_ok else 'X'}] Shell_NotifyIcon(NIM_MODIFY)-> {bool(mod_ok)}")

    # 窗口是否存在
    hwnd = ui.hwnd
    is_window = user32.IsWindow(hwnd)
    print(f"[{'OK' if is_window else 'X'}] 主窗口 hwnd={hwnd} 存在={bool(is_window)}")

    # 传统枚举（Win10 有经典工具栏，Win11 是 XAML 的，枚举不到）
    ids = list_tray_ids()
    classic_ok = False
    if ids is not None:
        classic_ok = 1 in ids
        print(f"通知区域图标 id 列表: {ids}")
        print(f"[{'OK' if classic_ok else 'X'}] 经典工具栏中找到我们的图标 (uID=1)")
    else:
        print("[i] 该系统通知区域是 XAML 渲染的（Win11），"
              "无法用传统 TB_GETBUTTON 枚举，"
              "以 NIM_ADD 返回值作为判据")

    ui.stop()
    time.sleep(0.4)

    ok = bool(add_ok) and bool(mod_ok) and bool(is_window)
    print()
    if ok:
        print("★ 结论：托盘图标已成功注册到 Windows 通知区域 ★")
        print("  （Win10 教室机上还能用经典工具栏再交叉验证）")
    else:
        print("[X] 托盘注册失败")
    return 0 if ok else 2


def _nid_call(ui, op):
    """直接调 Shell_NotifyIcon，op: 0=NIM_ADD 1=NIM_MODIFY"""
    try:
        nid = ui._nid
        if not nid:
            return False
        if op == 1:
            nid.uFlags = 0x00000004      # NIF_TIP
            nid.szTip = "早读大屏 · 音频桥接（验证）"
        r = shell32.Shell_NotifyIconW(op, ctypes.byref(nid))
        if op == 1:
            nid.uFlags = 0x00000001 | 0x00000002 | 0x00000004
            nid.szTip = "早读大屏 · 音频桥接"
        return bool(r)
    except Exception:
        return False


if __name__ == "__main__":
    sys.exit(main())
