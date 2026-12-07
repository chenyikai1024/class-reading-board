#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
原生 Win32 托盘图标 + 控制面板窗口（纯 ctypes，不依赖 pystray / tkinter）。

为什么要自己写？
  1. pystray 的 Windows 后端要求消息循环跑在**主线程**，
     而我们的主线程被 asyncio 占着 —— 结果就是托盘图标根本不出现。
  2. 打包成无控制台 exe 后，pystray 静默失败，老师看到的是「双击了没反应」。
  3. tkinter 在部分精简版 Python 里没有编译进来（这台机器就没有），
     打包会直接失败。

所以这里用 ctypes 直接调 Win32 API：
  · Shell_NotifyIconW  → 真正的系统托盘图标
  · CreateWindowExW   → 真正的控制面板窗口（带按钮、状态、电平条）
  · 消息循环在主线程  → 和 Win32 规范一致，托盘一定出得来

窗口上提供：
  · 打开大屏
  · 开始 / 停止麦克风
  · 重新校准底噪
  · 开机自启开关
  · 实时电平条 + 状态文字
"""

import ctypes
import os
import struct
import sys
import threading

from ctypes import wintypes

try:
    from micicon import ICON_16, ICON_32
except Exception:      # 源码模式下同目录 import
    import base64
    ICON_16 = b""
    ICON_32 = b""

user32 = ctypes.WinDLL("user32", use_last_error=True)
shell32 = ctypes.WinDLL("shell32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
gdi32 = ctypes.WinDLL("gdi32", use_last_error=True)

# ── 常量 ────────────────────────────────────────────────
WM_DESTROY = 0x0002
WM_CLOSE = 0x0010
WM_COMMAND = 0x0111
WM_PAINT = 0x000F
WM_TIMER = 0x0113
WM_LBUTTONUP = 0x0202
WM_LBUTTONDBLCLK = 0x0203
WM_RBUTTONUP = 0x0205
WM_APP = 0x8000
WM_TRAY = WM_APP + 1

NIM_ADD = 0x00000000
NIM_MODIFY = 0x00000001
NIM_DELETE = 0x00000002
NIM_SETVERSION = 0x00000004

NIF_MESSAGE = 0x00000001
NIF_ICON = 0x00000002
NIF_TIP = 0x00000004
NIF_INFO = 0x00000010

NOTIFYICON_VERSION_4 = 4

MF_STRING = 0x00000000
MF_SEPARATOR = 0x00000800
MF_CHECKED = 0x00000008
MF_UNCHECKED = 0x00000000

TPM_RIGHTBUTTON = 0x0002
TPM_RETURNCMD = 0x0100

IDI_APPLICATION = 32512
WS_OVERLAPPEDWINDOW = 0x00CF0000
WS_VISIBLE = 0x10000000
WS_CHILD = 0x40000000
BS_PUSHBUTTON = 0x00000000
BS_AUTOCHECKBOX = 0x00000003
ES_LEFT = 0x0000
SW_SHOW = 5
SW_HIDE = 0
CW_USEDEFAULT = -2147483648

# 按钮/菜单 ID
ID_OPEN = 1001
ID_MIC = 1002
ID_CAL = 1003
ID_AUTO = 1004
ID_EXIT = 1005
ID_DESKTOP = 1006      # 创建桌面快捷方式
ID_PROGRESS = 1007     # 安装/初始化进度条
ID_TRAY_OPEN = 2001
ID_TRAY_MIC = 2002
ID_TRAY_CAL = 2003
ID_TRAY_AUTO = 2004
ID_TRAY_EXIT = 2005
ID_TRAY_DESKTOP = 2006

BM_GETCHECK = 0x00F0
BM_SETCHECK = 0x00F1

# 状态文本用的控件 id
ID_STATUS = 901
ID_DEVICE = 902
ID_LATENCY = 903
ID_METER = 904
ID_HINT = 905
ID_TITLE = 900

GWLP_USERDATA = -21


class GUID(ctypes.Structure):
    _fields_ = [
        ("Data1", wintypes.DWORD),
        ("Data2", wintypes.WORD),
        ("Data3", wintypes.WORD),
        ("Data4", ctypes.c_byte * 8),
    ]


class NOTIFYICONDATAW(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.DWORD),
        ("hWnd", wintypes.HWND),
        ("uID", wintypes.UINT),
        ("uFlags", wintypes.UINT),
        ("uCallbackMessage", wintypes.UINT),
        ("hIcon", wintypes.HICON),
        ("szTip", wintypes.WCHAR * 128),
        ("dwState", wintypes.DWORD),
        ("dwStateMask", wintypes.DWORD),
        ("szInfo", wintypes.WCHAR * 256),
        ("uTimeoutOrVersion", wintypes.UINT),
        ("szInfoTitle", wintypes.WCHAR * 64),
        ("dwInfoFlags", wintypes.DWORD),
        ("guidItem", GUID),
        ("hBalloonIcon", wintypes.HICON),
    ]


class WNDCLASSW(ctypes.Structure):
    _fields_ = [
        ("style", wintypes.UINT),
        ("lpfnWndProc", ctypes.WINFUNCTYPE(ctypes.c_longlong, wintypes.HWND,
                                           wintypes.UINT, wintypes.WPARAM,
                                           wintypes.LPARAM)),
        ("cbClsExtra", ctypes.c_int),
        ("cbWndExtra", ctypes.c_int),
        ("hInstance", wintypes.HINSTANCE),
        ("hIcon", wintypes.HICON),
        ("hCursor", wintypes.HANDLE),
        ("hbrBackground", wintypes.HBRUSH),
        ("lpszMenuName", wintypes.LPCWSTR),
        ("lpszClassName", wintypes.LPCWSTR),
    ]


WNDPROC = ctypes.WINFUNCTYPE(ctypes.c_longlong, wintypes.HWND, wintypes.UINT,
                             wintypes.WPARAM, wintypes.LPARAM)

# hwnd → WinUI 实例（窗口过程回调里要用）
_WINDOW_REGISTRY = {}

# ── API 原型 ───────────────────────────────────────────
user32.CreateWindowExW.restype = wintypes.HWND
user32.CreateWindowExW.argtypes = [wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR,
                                    wintypes.DWORD, ctypes.c_int, ctypes.c_int,
                                    ctypes.c_int, ctypes.c_int, wintypes.HWND,
                                    wintypes.HMENU, wintypes.HINSTANCE, wintypes.LPVOID]
user32.RegisterClassW.restype = wintypes.ATOM
user32.RegisterClassW.argtypes = [ctypes.POINTER(WNDCLASSW)]
user32.DefWindowProcW.restype = ctypes.c_longlong
user32.DefWindowProcW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
user32.SendMessageW.restype = ctypes.c_longlong
user32.SendMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
user32.PostMessageW.restype = wintypes.BOOL
user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
user32.SetWindowTextW.restype = wintypes.BOOL
user32.SetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPCWSTR]
user32.GetWindowTextW.restype = ctypes.c_int
user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
user32.CreatePopupMenu.restype = wintypes.HMENU
user32.CreatePopupMenu.argtypes = []
user32.AppendMenuW.restype = wintypes.BOOL
user32.AppendMenuW.argtypes = [wintypes.HMENU, wintypes.UINT, ctypes.c_ulong,
                               wintypes.LPCWSTR]
user32.TrackPopupMenu.restype = wintypes.UINT
user32.TrackPopupMenu.argtypes = [wintypes.HMENU, wintypes.UINT, ctypes.c_int,
                                  ctypes.c_int, ctypes.c_int, wintypes.HWND,
                                  wintypes.LPCVOID]
user32.DestroyMenu.argtypes = [wintypes.HMENU]
user32.GetCursorPos.argtypes = [ctypes.POINTER(wintypes.POINT)]
user32.PostQuitMessage.argtypes = [ctypes.c_int]
user32.SetForegroundWindow.argtypes = [wintypes.HWND]
user32.SetTimer.restype = ctypes.c_void_p
user32.SetTimer.argtypes = [wintypes.HWND, ctypes.c_void_p, wintypes.UINT,
                             wintypes.LPVOID]
user32.KillTimer.argtypes = [wintypes.HWND, ctypes.c_void_p]
user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
user32.InvalidateRect.argtypes = [wintypes.HWND, ctypes.c_void_p, wintypes.BOOL]
user32.IsWindowVisible.restype = wintypes.BOOL
user32.IsWindowVisible.argtypes = [wintypes.HWND]
user32.CreateIconIndirect.restype = wintypes.HICON
user32.CreateIconIndirect.argtypes = [ctypes.c_void_p]
user32.DestroyIcon.argtypes = [wintypes.HICON]
user32.GetSystemMetrics.restype = ctypes.c_int
user32.GetSystemMetrics.argtypes = [ctypes.c_int]
user32.LoadIconW.restype = wintypes.HICON
user32.LoadIconW.argtypes = [wintypes.HINSTANCE, wintypes.LPCWSTR]
user32.LoadCursorW.restype = wintypes.HANDLE
user32.LoadCursorW.argtypes = [wintypes.HINSTANCE, wintypes.LPCWSTR]
user32.GetMessageW.restype = ctypes.c_int
user32.GetMessageW.argtypes = [ctypes.POINTER(wintypes.MSG), wintypes.HWND,
                               wintypes.UINT, wintypes.UINT]
user32.TranslateMessage.argtypes = [ctypes.POINTER(wintypes.MSG)]
user32.DispatchMessageW.restype = ctypes.c_longlong
user32.DispatchMessageW.argtypes = [ctypes.POINTER(wintypes.MSG)]
user32.BeginPaint.restype = wintypes.HDC
user32.BeginPaint.argtypes = [wintypes.HWND, ctypes.c_void_p]
user32.EndPaint.argtypes = [wintypes.HWND, ctypes.c_void_p]
user32.GetClientRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
user32.FillRect.restype = ctypes.c_int
user32.FillRect.argtypes = [wintypes.HDC, ctypes.POINTER(wintypes.RECT),
                            wintypes.HBRUSH]
try:
    _SetWindowLongPtrW = user32.SetWindowLongPtrW
except AttributeError:      # 32 位系统
    _SetWindowLongPtrW = user32.SetWindowLongW
_SetWindowLongPtrW.restype = ctypes.c_longlong
_SetWindowLongPtrW.argtypes = [wintypes.HWND, ctypes.c_int, ctypes.c_longlong]
user32.SetWindowLongPtrW = _SetWindowLongPtrW
user32.GetWindowLongPtrW.restype = ctypes.c_longlong
user32.GetWindowLongPtrW.argtypes = [wintypes.HWND, ctypes.c_int]
shell32.Shell_NotifyIconW.restype = wintypes.BOOL
shell32.Shell_NotifyIconW.argtypes = [wintypes.DWORD, ctypes.POINTER(NOTIFYICONDATAW)]
shell32.Shell_NotifyIconW.restype = wintypes.BOOL

kernel32.GetModuleHandleW.restype = wintypes.HMODULE
kernel32.GetModuleHandleW.argtypes = [wintypes.LPCWSTR]

gdi32.CreateSolidBrush.restype = wintypes.HBRUSH
gdi32.CreateSolidBrush.argtypes = [wintypes.COLORREF]
gdi32.DeleteObject.argtypes = [wintypes.HGDIOBJ]
gdi32.SelectObject.restype = wintypes.HGDIOBJ
gdi32.SelectObject.argtypes = [wintypes.HDC, wintypes.HGDIOBJ]
gdi32.CreateCompatibleDC.restype = wintypes.HDC
gdi32.CreateCompatibleDC.argtypes = [wintypes.HDC]
gdi32.DeleteDC.argtypes = [wintypes.HDC]
gdi32.CreateBitmap.restype = wintypes.HBITMAP
gdi32.CreateBitmap.argtypes = [ctypes.c_int, ctypes.c_int, wintypes.UINT,
                                wintypes.UINT, ctypes.c_void_p]
gdi32.SetBitmapBits.argtypes = [wintypes.HBITMAP, wintypes.UINT, ctypes.c_void_p]

# ICONINFO / BITMAPINFOHEADER（用于内存构造图标）
class BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [
        ("biSize", wintypes.DWORD), ("biWidth", ctypes.c_long),
        ("biHeight", ctypes.c_long), ("biPlanes", wintypes.WORD),
        ("biBitCount", wintypes.WORD), ("biCompression", wintypes.DWORD),
        ("biSizeImage", wintypes.DWORD), ("biXPelsPerMeter", ctypes.c_long),
        ("biYPelsPerMeter", ctypes.c_long), ("biClrUsed", wintypes.DWORD),
        ("biClrImportant", wintypes.DWORD),
    ]


class ICONINFO(ctypes.Structure):
    _fields_ = [
        ("fIcon", wintypes.BOOL), ("xHotspot", wintypes.DWORD),
        ("yHotspot", wintypes.DWORD), ("hbmMask", wintypes.HBITMAP),
        ("hbmColor", wintypes.HBITMAP),
    ]


def _make_icon_handle(raw):
    """
    从内嵌的 RT_ICON 资源构造一个 HICON。

    RT_ICON = BITMAPINFOHEADER + XOR 位图 + AND 掩码
    CreateIconIndirect 需要的是两份位图（颜色 + 掩码），所以要拆开。
    """
    if not raw:
        return user32.LoadIconW(None, ctypes.c_wchar_p(IDI_APPLICATION))
    try:
        hdr_size = struct.unpack_from("<I", raw, 0)[0]
        width = struct.unpack_from("<i", raw, 4)[0]
        height = struct.unpack_from("<i", raw, 8)[0]
        bpp = struct.unpack_from("<H", raw, 14)[0]
        img_size = struct.unpack_from("<I", raw, 20)[0]
        xor = raw[hdr_size:hdr_size + img_size]
        and_mask = raw[hdr_size + img_size:]

        # 颜色位图：32bpp BGRA，双倍高度（XOR + AND 拼在一起）
        color_hdr = struct.pack("<IiiHHIIiiII", 40, width, height * 2, 1, 32,
                                0, len(xor) + len(and_mask), 0, 0, 0, 0)
        color_bits = color_hdr + xor + and_mask

        hbm_color = gdi32.CreateBitmap(int(width), int(height * 2), 1, 32,
                                       color_bits)
        hbm_mask = gdi32.CreateBitmap(int(width), int(height), 1, 1, and_mask)

        ii = ICONINFO()
        ii.fIcon = True
        ii.hbmColor = hbm_color
        ii.hbmMask = hbm_mask
        hicon = user32.CreateIconIndirect(ctypes.byref(ii))
        gdi32.DeleteObject(hbm_color)
        gdi32.DeleteObject(hbm_mask)
        if hicon:
            return hicon
    except Exception:
        pass
    return user32.LoadIconW(None, ctypes.c_wchar_p(IDI_APPLICATION))


class WinUI:
    """
    托盘图标 + 控制面板窗口。

    必须在**主线程**创建并跑消息循环 —— Win32 规范如此，
    这也是之前 pystray 托盘出不来的根本原因。
    """

    def __init__(self, on_open=None, on_toggle_mic=None, on_calibrate=None,
                 on_toggle_autostart=None, on_exit=None,
                 get_state=None, get_level=None):
        self.on_open = on_open or (lambda: None)
        self.on_toggle_mic = on_toggle_mic or (lambda: None)
        self.on_calibrate = on_calibrate or (lambda: None)
        self.on_toggle_autostart = on_toggle_autostart or (lambda: None)
        self.on_exit = on_exit or (lambda: None)
        # get_state() -> {"status": str, "device": str, "latency": str,
        #                 "autostart": bool, "mic_on": bool}
        self.get_state = get_state or (lambda: {})
        self.get_level = get_level or (lambda: 0.0)

        self.hwnd = None
        self._hicon = None
        self._nid = None
        self._class_name = "EzdBridgePanel"
        self._wndproc = None
        self._hwnds = {}
        self._running = False
        self._mic_on = True
        self._autostart = False
        self._last_level = 0.0
        self._progress = 0          # 安装进度 0..100
        self._progress_text = ""
        self.on_make_desktop = None  # 由 bridge.py 注入

    # ── 生命周期 ───────────────────────────────────────
    def start(self):
        """创建窗口 + 托盘图标。必须在主线程调用。"""
        try:
            self._create_window()
            self._add_tray()
            self._running = True
            return True
        except Exception as e:
            _log(f"[UI] 创建失败: {e}")
            return False

    def _create_window(self):
        hinst = kernel32.GetModuleHandleW(None)

        self._wndproc = WNDPROC(self._on_message)

        wc = WNDCLASSW()
        wc.style = 0x0008 | 0x0002      # CS_DBLCLKS | CS_HREDRAW
        wc.lpfnWndProc = self._wndproc
        wc.hInstance = hinst
        wc.hIcon = user32.LoadIconW(None, ctypes.c_wchar_p(IDI_APPLICATION))
        wc.hCursor = user32.LoadCursorW(None, ctypes.c_wchar_p(32512))
        wc.hbrBackground = 16            # COLOR_BTNFACE+1
        wc.lpszClassName = self._class_name

        user32.RegisterClassW(ctypes.byref(wc))

        self.hwnd = user32.CreateWindowExW(
            0, self._class_name, "早读大屏 · 音频桥接",
            WS_OVERLAPPEDWINDOW,
            CW_USEDEFAULT, CW_USEDEFAULT, 460, 370,
            None, None, hinst, None)
        if not self.hwnd:
            raise RuntimeError("CreateWindowExW 失败")

        # 把 python 对象登记到全局表（用 hwnd 索引）
        # 不能用 ctypes.pointer(self) 塞进 GWLP_USERDATA ——
        # ctypes 对普通 Python 对象取指针会抛 "_type_ must have storage info"。
        _WINDOW_REGISTRY[self.hwnd] = self

        self._build_controls(hinst)
        user32.ShowWindow(self.hwnd, SW_HIDE)   # 默认藏起来，只显示托盘

        # 定时刷新状态（100ms）
        user32.SetTimer(self.hwnd, None, 100, None)
    def _build_controls(self, hinst):
        def mk(label, cid, style, x, y, w, h, cls="STATIC"):
            h = user32.CreateWindowExW(
                0, cls, label, style | WS_CHILD | WS_VISIBLE,
                x, y, w, h, self.hwnd, ctypes.cast(ctypes.c_void_p(cid),
                                                   wintypes.HMENU),
                hinst, None)
            self._hwnds[cid] = h
            return h

        mk("🌿 早读大屏 · 音频桥接", ID_TITLE, 0, 18, 14, 410, 26)
        mk("状态：", ID_STATUS, 0, 18, 48, 410, 20)
        mk("设备：", ID_DEVICE, 0, 18, 70, 410, 20)
        mk("延迟：", ID_LATENCY, 0, 18, 92, 410, 20)

        # 实时电平条
        mk("实时音量", ID_HINT, 0, 18, 120, 100, 18)
        self._meter_hwnd = mk("", ID_METER, 0, 112, 119, 316, 20)

        # 安装进度条
        mk("初始化", ID_HINT, 0, 18, 150, 100, 18)
        self._progress_hwnd = mk("", ID_PROGRESS, 0, 112, 149, 316, 20)
        self._progress_label = mk("", ID_STATUS, 0, 18, 172, 410, 18)

        # 主操作
        mk("打开大屏", ID_OPEN, BS_PUSHBUTTON, 18, 200, 104, 32, "BUTTON")
        mk("开始/停止麦克风", ID_MIC, BS_PUSHBUTTON, 130, 200, 148, 32, "BUTTON")
        mk("重新校准", ID_CAL, BS_PUSHBUTTON, 286, 200, 142, 32, "BUTTON")

        mk("一键安装", ID_DESKTOP, BS_PUSHBUTTON, 18, 240, 194, 32, "BUTTON")
        mk("退出程序", ID_EXIT, BS_PUSHBUTTON, 220, 240, 208, 32, "BUTTON")

        # 开机自启复选框
        self._auto_hwnd = mk("开机自动启动（推荐）", ID_AUTO, BS_AUTOCHECKBOX,
                             18, 282, 300, 24, "BUTTON")

        mk("双击托盘图标可打开此窗口 · 数据保存在本机", ID_HINT, 0, 18, 314, 410, 18)

    # ── 托盘 ───────────────────────────────────────────
    def _add_tray(self):
        self._hicon = _make_icon_handle(ICON_32)

        nid = NOTIFYICONDATAW()
        nid.cbSize = ctypes.sizeof(NOTIFYICONDATAW)
        nid.hWnd = self.hwnd
        nid.uID = 1
        nid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP
        nid.uCallbackMessage = WM_TRAY
        nid.hIcon = self._hicon
        nid.szTip = "早读大屏 · 音频桥接"
        self._nid = nid

        if not shell32.Shell_NotifyIconW(NIM_ADD, ctypes.byref(nid)):
            raise RuntimeError("Shell_NotifyIconW 失败")

        # v4 回调格式：wParam 带 icon id，lParam 低16位是事件
        tmp = NOTIFYICONDATAW()
        tmp.cbSize = ctypes.sizeof(NOTIFYICONDATAW)
        tmp.uID = 1
        tmp.uTimeoutOrVersion = NOTIFYICON_VERSION_4
        shell32.Shell_NotifyIconW(NIM_SETVERSION, ctypes.byref(tmp))

    def notify(self, message, title="早读大屏桥接"):
        """弹气泡通知"""
        if not self._nid:
            return
        nid = self._nid
        nid.uFlags = NIF_INFO
        nid.szInfo = message
        nid.szInfoTitle = title
        nid.dwInfoFlags = 1        # NIIF_INFO
        shell32.Shell_NotifyIconW(NIM_MODIFY, ctypes.byref(nid))
        nid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP
        nid.szInfo = ""
        nid.dwInfoFlags = 0

    def show_panel(self):
        if self.hwnd:
            user32.ShowWindow(self.hwnd, SW_SHOW)
            user32.SetForegroundWindow(self.hwnd)

    def hide_panel(self):
        if self.hwnd:
            user32.ShowWindow(self.hwnd, SW_HIDE)

    # ── 消息循环 ───────────────────────────────────────
    def run(self):
        """主线程消息循环。阻塞直到退出。"""
        msg = wintypes.MSG()
        while self._running:
            r = user32.GetMessageW(ctypes.byref(msg), None, 0, 0)
            if r in (0, -1):
                break
            user32.TranslateMessage(ctypes.byref(msg))
            user32.DispatchMessageW(ctypes.byref(msg))

    def stop(self):
        self._running = False
        if self.hwnd:
            user32.PostMessageW(self.hwnd, WM_CLOSE, 0, 0)

    def quit(self):
        self._running = False
        user32.PostQuitMessage(0)

    # ── 窗口过程 ───────────────────────────────────────
    def _on_message(self, hwnd, msg, wparam, lparam):
        try:
            if msg == WM_TRAY:
                # v4: lParam 低16位 = 事件, 高16位 = 图标 id
                event = lparam & 0xFFFF
                if event == WM_RBUTTONUP:
                    self._show_tray_menu()
                    return 0
                if event == WM_LBUTTONUP or event == WM_LBUTTONDBLCLK:
                    self.show_panel()
                    return 0
                return 0

            if msg == WM_COMMAND:
                cid = wparam & 0xFFFF
                if cid == ID_OPEN:
                    self.on_open()
                elif cid == ID_MIC:
                    self._mic_on = not self._mic_on
                    self.on_toggle_mic(self._mic_on)
                elif cid == ID_CAL:
                    self.on_calibrate()
                elif cid == ID_AUTO:
                    want = 0xF0  # BM_GETCHECK
                    cur = user32.SendMessageW(self._auto_hwnd, BM_GETCHECK, 0, 0)
                    self.on_toggle_autostart(bool(cur))
                elif cid == ID_DESKTOP:
                    if self.on_make_desktop: self.on_make_desktop()
                elif cid == ID_EXIT:
                    self.on_exit()
                return 0

            if msg == WM_TIMER:
                self._refresh()
                return 0

            if msg == WM_PAINT:
                if hwnd == getattr(self, '_progress_hwnd', None):
                    self._paint_progress()
                else:
                    self._paint()
                return 0

            if msg == WM_CLOSE:
                # 关窗口 = 最小化到托盘，不退出
                self.hide_panel()
                return 0

            if msg == WM_DESTROY:
                self._cleanup()
                user32.PostQuitMessage(0)
                return 0
        except Exception as e:
            _log(f"[UI] 消息处理异常: {e}")
        return user32.DefWindowProcW(hwnd, msg, wparam, lparam)

    def _cleanup(self):
        if self._nid:
            shell32.Shell_NotifyIconW(NIM_DELETE, ctypes.byref(self._nid))
        if self._hicon:
            user32.DestroyIcon(self._hicon)
            self._hicon = None
        self._running = False

    # ── 刷新状态 ───────────────────────────────────────
    def _refresh(self):
        if not self.hwnd or not user32.IsWindowVisible(self.hwnd):
            return
        try:
            st = self.get_state() or {}
            self._autostart = bool(st.get("autostart"))
            self._mic_on = bool(st.get("mic_on", self._mic_on))

            user32.SetWindowTextW(self._hwnds[ID_STATUS],
                                  "状态：" + (st.get("status") or "运行中"))
            user32.SetWindowTextW(self._hwnds[ID_DEVICE],
                                  "设备：" + (st.get("device") or "未连接"))
            user32.SetWindowTextW(self._hwnds[ID_LATENCY],
                                  "延迟：" + (st.get("latency") or "-"))

            # 复选框状态
            user32.SendMessageW(self._auto_hwnd, BM_SETCHECK,
                                 1 if self._autostart else 0, 0)
            self._last_level = float(self.get_level() or 0.0)
            user32.InvalidateRect(self._meter_hwnd, None, False)
        except Exception:
            pass

    def _paint(self):
        hdc = user32.BeginPaint(self._meter_hwnd, None)
        try:
            if not hdc:
                return
            rect = wintypes.RECT()
            user32.GetClientRect(self._meter_hwnd, ctypes.byref(rect))
            w, h = rect.right - rect.left, rect.bottom - rect.top

            # 背景
            br_bg = gdi32.CreateSolidBrush(0x00F0F0F0)
            old = gdi32.SelectObject(hdc, br_bg)
            user32.FillRect(hdc, ctypes.byref(rect), br_bg)

            # 进度
            lvl = max(0.0, min(100.0, self._last_level))
            if lvl > 0:
                bw = int(w * lvl / 100.0)
                color = 0x00E0C060 if lvl < 85 else 0x0050B0E0
                br = gdi32.CreateSolidBrush(color)
                r2 = wintypes.RECT(0, 0, bw, h)
                user32.FillRect(hdc, ctypes.byref(r2), br)
                gdi32.DeleteObject(br)

            gdi32.SelectObject(hdc, old)
            gdi32.DeleteObject(br_bg)
        finally:
            user32.EndPaint(self._meter_hwnd, None)

    def set_progress(self, value, text=""):
        """设置安装进度 0..100，界面实时刷新"""
        self._progress = max(0, min(100, int(value)))
        self._progress_text = text or ""
        try:
            if self._progress_label:
                user32.SetWindowTextW(self._progress_label,
                                      self._progress_text or f"进度 {self._progress}%")
            if self._progress_hwnd:
                user32.InvalidateRect(self._progress_hwnd, None, False)
        except Exception:
            pass

    def _paint_progress(self):
        hdc = user32.BeginPaint(self._progress_hwnd, None)
        try:
            if not hdc: return
            rect = wintypes.RECT()
            user32.GetClientRect(self._progress_hwnd, ctypes.byref(rect))
            w, h = rect.right - rect.left, rect.bottom - rect.top

            br_bg = gdi32.CreateSolidBrush(0x00F0F0F0)
            gdi32.SelectObject(hdc, br_bg)
            user32.FillRect(hdc, ctypes.byref(rect), br_bg)
            gdi32.DeleteObject(br_bg)

            if self._progress > 0:
                bw = int(w * self._progress / 100.0)
                # BGR: 绿色 0x00B0E060
                br = gdi32.CreateSolidBrush(0x00B0E060)
                r2 = wintypes.RECT(0, 0, bw, h)
                user32.FillRect(hdc, ctypes.byref(r2), br)
                gdi32.DeleteObject(br)
        finally:
            user32.EndPaint(self._progress_hwnd, None)

    # ── 托盘右键菜单 ───────────────────────────────────
    def _show_tray_menu(self):
        try:
            menu = user32.CreatePopupMenu()
            user32.AppendMenuW(menu, MF_STRING, ID_TRAY_OPEN, "打开大屏")
            user32.AppendMenuW(menu, MF_STRING, ID_TRAY_MIC,
                               "停止麦克风" if self._mic_on else "启动麦克风")
            user32.AppendMenuW(menu, MF_STRING, ID_TRAY_CAL, "重新校准底噪（3 秒）")
            user32.AppendMenuW(menu, MF_STRING, ID_TRAY_DESKTOP, "创建桌面快捷方式")
            user32.AppendMenuW(menu, MF_SEPARATOR, 0, None)
            user32.AppendMenuW(
                menu,
                MF_STRING | (MF_CHECKED if self._autostart else MF_UNCHECKED),
                ID_TRAY_AUTO, "开机自动启动")
            user32.AppendMenuW(menu, MF_SEPARATOR, 0, None)
            user32.AppendMenuW(menu, MF_STRING, ID_TRAY_EXIT, "退出")

            pt = wintypes.POINT()
            user32.GetCursorPos(ctypes.byref(pt))
            user32.SetForegroundWindow(self.hwnd)
            cmd = user32.TrackPopupMenu(menu, TPM_RIGHTBUTTON | TPM_RETURNCMD,
                                        pt.x, pt.y, 0, self.hwnd, None)
            user32.PostMessageW(self.hwnd, 0, 0, 0)   # 消除菜单残留
            user32.DestroyMenu(menu)

            if cmd == ID_TRAY_OPEN:
                self.on_open()
            elif cmd == ID_TRAY_MIC:
                self._mic_on = not self._mic_on
                self.on_toggle_mic(self._mic_on)
            elif cmd == ID_TRAY_CAL:
                self.on_calibrate()
            elif cmd == ID_TRAY_DESKTOP:
                if self.on_make_desktop: self.on_make_desktop()
            elif cmd == ID_TRAY_AUTO:
                self.on_toggle_autostart(not self._autostart)
            elif cmd == ID_TRAY_EXIT:
                self.on_exit()
        except Exception as e:
            _log(f"[UI] 托盘菜单异常: {e}")


def _log(msg):
    try:
        if sys.stdout is not None:
            sys.stdout.write(str(msg) + "\n")
    except Exception:
        pass


if __name__ == "__main__":
    print("这是 WinUI 模块，由 bridge.py 调用。")
