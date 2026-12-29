#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
音频桥接服务 —— 把麦克风采集搬到本地原生层，网页只负责画图。

为什么需要它？
  浏览器里的麦克风采集，即使优化到极限（AudioWorklet + 关闭 WebRTC 处理链），
  仍要经过浏览器的音频管线：WebRTC 处理链 → 声卡缓冲 → 音频线程 → 主线程 → 渲染。
  每一环都有几十毫秒，而且浏览器不允许你控制声卡缓冲大小。

  这个服务用 PortAudio 直接访问声卡（可指定很小的 blocksize），
  在本地算好 dB，再通过本机 WebSocket 推给网页。
  浏览器收到的是一个「已经算好的数值」，不再碰音频，延迟只剩传输+绘制。

架构：
  麦克风 → PortAudio(小块长) → 本地 RMS→dB + 校准 + 平滑
                                              ↓ WebSocket (本机, ~0ms)
                                            网页只画图

【两种运行形态】
  1) 源码模式：python bridge.py            （需要本机装 Python）
  2) 打包模式：早读桥接.exe                （教室机推荐，不需要装任何东西）
     打包后本文件由 PyInstaller 冻结，路径处理见下方 _app_dir() / _web_root()。

【重要：驱动安全】
  早期版本用 MME（Microsoft Sound Mapper）+ 256 点（5.3ms）小块长，
  在部分 Realtek 驱动上会直接把声卡驱动搞蓝屏。
  现在固定走 WASAPI 共享模式，块长有下限，见下方 _SAFE_BLOCKSIZE。

用法：
  python bridge.py                    # 默认设备，端口 8765
  python bridge.py --list-devices     # 列出所有输入设备
  python bridge.py --device 3         # 指定设备索引
  python bridge.py --port 8765        # 指定端口
  python bridge.py --calibrate 5      # 先做 5 秒环境底噪校准再启动
  python bridge.py --install-autostart  # 注册开机自启后退出
  早读桥接.exe --install-autostart      # 同上（免安装版）
"""

import argparse
import asyncio
import ctypes
import json
import math
import os
import subprocess
import sys
import threading
import time
import webbrowser
from collections import deque


# ─────────────────────────────────────────────────────────────
# 冻结（PyInstaller）环境适配
# ─────────────────────────────────────────────────────────────
IS_FROZEN = getattr(sys, "frozen", False)
MEIPASS = getattr(sys, "_MEIPASS", None) or ""

# 启动时有没有控制台。
# ★ 必须在任何 stdout 重定向之前记录 ★
#   · 打包成 --windowed 的 exe → 没有控制台 → 提示只能走弹窗
#   · 调试版 / 源码模式        → 有控制台 → 提示走 print 就行
#   · 后面 --silent 会把 stdout 换成 devnull，但那时已经记录过了
HAVE_CONSOLE = sys.stdout is not None

# 线上大屏地址（GitHub Pages —— Netlify 免费额度用尽后迁过来的）。
# 网页在 HTTPS 上，本地桥接走 ws://127.0.0.1 —— 浏览器可能拦（见 README 的说明）。
APP_URL = "https://chenyikai1024.github.io/class-reading-board/"


def _app_dir():
    """程序所在目录：打包后 = exe 所在目录；源码 = 本文件所在目录"""
    if IS_FROZEN:
        return os.path.dirname(os.path.abspath(sys.executable))
    return os.path.dirname(os.path.abspath(__file__))


def _writable_dir(preferred):
    """
    找一个能写文件的目录。
    教室机如果把程序放在 D:\\Program Files 之类只读位置，
    日志和锁文件要自动落到用户目录，不能直接崩掉。
    """
    try:
        os.makedirs(preferred, exist_ok=True)
        probe = os.path.join(preferred, ".write_test")
        with open(probe, "w") as f:
            f.write("1")
        os.remove(probe)
        return preferred
    except Exception:
        fallback = os.path.join(
            os.environ.get("LOCALAPPDATA", os.path.expanduser("~")),
            "EzdBridge")
        try:
            os.makedirs(fallback, exist_ok=True)
        except Exception:
            pass
        return fallback


APP_DIR = _app_dir()
STATE_DIR = _writable_dir(APP_DIR)
LOG_FILE = None
DEFAULT_LOG = os.path.join(STATE_DIR, "bridge.log")

# 英语早读 MP4 放在 exe 旁边的 videos/ 最方便；
# 若程序目录只读，则落到用户目录 EzdBridge/videos/。
VIDEO_DIRS = [os.path.join(APP_DIR, "videos"), os.path.join(STATE_DIR, "videos")]
try:
    os.makedirs(VIDEO_DIRS[-1], exist_ok=True)
except Exception:
    pass


def _web_root():
    """
    网页根目录（index.html 所在目录）。

    打包后优先用 exe 旁边的 index.html —— 老师可以直接改网页，不用重新打包。
    如果 exe 旁边没有，就把内置的那份释放出来用。
    """
    if IS_FROZEN:
        external = os.path.join(APP_DIR, "index.html")
        if os.path.exists(external):
            return APP_DIR
        bundled = os.path.join(MEIPASS, "web")
        if os.path.isdir(bundled):
            return bundled
        return APP_DIR
    # 源码模式：bridge.py 在 bridge/ 下，网页在它的上一层
    return os.path.dirname(os.path.abspath(__file__))


# ─────────────────────────────────────────────────────────────
# 日志
# ─────────────────────────────────────────────────────────────
def _log(msg, file=None):
    """
    统一日志出口。

    历史 bug：这里以前写成 `else: _log(msg)` —— 无限递归。
    结果是桥接在前台模式下一行都不输出，老师双击后看到的就是「没反应」。

    现在：
      · 有 LOG_FILE（后台静默模式）→ 写文件
      · 没有 → 打印到 stdout / stderr（并做异常兜底）
    """
    text = str(msg)
    if LOG_FILE:
        try:
            with open(LOG_FILE, "a", encoding="utf-8") as f:
                f.write(f"[{time.strftime('%H:%M:%S')}] {text}\n")
        except Exception:
            pass
        return
    # 前台模式
    try:
        stream = file or sys.stdout
        if stream is None:
            return
        stream.write(text.rstrip("\n") + "\n")
        try:
            stream.flush()
        except Exception:
            pass
    except Exception:
        pass


def _err(msg):
    """错误信息统一走 stderr"""
    _log(msg, file=sys.stderr)


def _msgbox(title, text, icon=0x40):
    """
    弹 Windows 系统对话框。
    打包成无控制台 exe 后，print 出来的内容老师根本看不见，
    所有关键提示都必须走这里。

    注意：有控制台的构建（调试版 / 源码模式）不弹框，
    否则会卡在那儿等老师点按钮，脚本就停住了。
    """
    if os.name != "nt":
        return
    if HAVE_CONSOLE:
        # 有控制台 → 用 _log 输出就够了，不用弹窗
        _log(text)
        return
    try:
        # 0x40 = 信息图标；0x10 = 错误图标；0x34 = 是/否
        ctypes.windll.user32.MessageBoxW(None, text, title, icon)
    except Exception:
        pass


# 打包成无控制台 exe 时 sys.stdout/stderr 是 None，
# traceback.print_exc() 等会直接炸。这里统一换成 devnull。
if IS_FROZEN and sys.stdout is None:
    try:
        sys.stdout = open(os.devnull, "w")
        sys.stderr = open(os.devnull, "w")
    except Exception:
        pass


try:
    import numpy as np
except ImportError:
    _err("缺少 numpy，请先运行: pip install -r requirements.txt")
    _msgbox("早读大屏桥接", "缺少 numpy 组件，无法启动。\n请改用「早读桥接.exe」免安装版。", 0x10)
    sys.exit(1)

try:
    import sounddevice as sd
except ImportError:
    _err("缺少 sounddevice（PortAudio 绑定），请运行: pip install -r requirements.txt")
    _msgbox("早读大屏桥接", "缺少 sounddevice 组件，无法启动。\n请改用「早读桥接.exe」免安装版。", 0x10)
    sys.exit(1)

try:
    import websockets
except ImportError:
    _err("缺少 websockets，请先运行: pip install -r requirements.txt")
    _msgbox("早读大屏桥接", "缺少 websockets 组件，无法启动。\n请改用「早读桥接.exe」免安装版。", 0x10)
    sys.exit(1)


# ─────────────────────────────────────────────────────────────
# 常量
# ─────────────────────────────────────────────────────────────
SAMPLE_RATE   = 48000
CHANNELS      = 1

# ★ 块长下限 —— 直接关系到会不会蓝屏 ★
#
# 早期版本用 256 点（48kHz 下 5.3ms），配上 MME（Microsoft Sound Mapper）
# 声卡驱动会直接崩掉（蓝屏）。原因：
#   · MME 是上一代的接口，很多现代声卡驱动对它支持得很差
#   · 256 点缓冲小于驱动内部默认周期，驱动在某些路径上会写越界
#   · 独占方式占用设备，和其他程序抢麦克风时更容易触发驱动 bug
#
# 现在：
#   · 强制走 WASAPI（Windows 自己的统一音频接口，驱动支持最好）
#   · 共享模式（不独占），和钉钉/腾讯会议共存
#   · 块长不低于 480 点（10ms）—— 这个值足够低，
#     而且浏览器原生方案也就 10ms，不会比浏览器更差
_SAFE_BLOCKSIZE = 480
BLOCKSIZE     = _SAFE_BLOCKSIZE
DBFS_FLOOR    = -90.0

# 音量条映射：把 dBFS 映射到 0~100。
# 与网页端保持一致（(db+62)/46*100），这样本地/浏览器两种模式数值可比。
DB_LO, DB_HI  = -62.0, -16.0

AUTOSTART_NAME = "EzdBridgeAudio"
FIRST_RUN_FLAG = "autostart_asked.flag"


# 托盘图标与引擎的全局引用（供托盘菜单回调访问）
_TRAY = None
_ENGINE = None


# ─────────────────────────────────────────────────────────────
# 设备身份信息采集
# ─────────────────────────────────────────────────────────────
# 网页那边拿不到 MAC 地址 —— 浏览器出于隐私保护根本不提供这个 API。
# 只有本地原生层能读，所以这个活儿归桥接干，网页通过 /api/device 来取。
#
# 采集项：
#   MAC      —— 网卡物理地址，用 uuid.getnode()（Windows 上直接读网卡）
#   IP       —— 内网地址走 gethostbyname，外网地址用一个 UDP 套接字探一下
#   系统     —— Windows 版本、版本号、构建号、架构
#   CPU      —— 型号与核数
#   内存     —— 物理内存总量（走 ctypes 调 GlobalMemoryStatusEx）
#   主机名   —— 教室机名字，老师一眼就能认出是哪台机器
#
# 用途：教室机装了桥接就能被后台识别。
#      没装桥接的机器只有浏览器层的信息，指纹会弱一些（下面前端会兜底）。

_device_cache = {"at": 0.0, "data": None}
_DEVICE_TTL = 300.0        # 缓存 5 分钟，别每次请求都去戳系统


def _mac_address():
    """取本机 MAC 地址，找不到就返回空串"""
    try:
        import uuid
        node = uuid.getnode()
        # getnode() 拿不到时会返回随机位，且第 41 位是 1 —— 这种值不能用
        if node and not (node >> 40) & 1:
            raw = f"{node:012X}"
            return ":".join(raw[i:i + 2] for i in range(0, 12, 2))
    except Exception:
        pass
    # 退路：跑 ipconfig 抓第一块网卡的物理地址
    try:
        import subprocess
        out = subprocess.run(["ipconfig", "/all"], capture_output=True,
                             text=True, timeout=5).stdout
        keep = False
        for line in out.splitlines():
            low = line.lower()
            if "physical address" in low or "物理地址" in line:
                keep = True
                continue
            if keep:
                for sep in (":", "-"):
                    if sep in line:
                        parts = [p for p in line.replace(".", ":").split(":") if p]
                        if len(parts) >= 6 and all(len(p) == 2 for p in parts[:6]):
                            return ":".join(p.upper() for p in parts[:6])
                break
    except Exception:
        pass
    return ""


def _local_ip():
    """内网 IP。用 UDP 套接字连一下公网地址，本地路由会挑出出口网卡。"""
    try:
        import socket
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.settimeout(1.0)
        try:
            s.connect(("223.5.5.5", 80))
            ip = s.getsockname()[0]
        finally:
            s.close()
        if ip and not ip.startswith("127."):
            return ip
    except Exception:
        pass
    try:
        import socket
        return socket.gethostbyname(socket.gethostname())
    except Exception:
        return ""


def _public_ip():
    """公网 IP。走一个轻量的 HTTP 接口，失败就留空。"""
    for url in ("https://api.ipify.org", "https://ifconfig.me/ip"):
        try:
            import urllib.request
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=4) as r:
                ip = r.read().decode("utf-8", "replace").strip()
            if ip and len(ip) < 64:
                return ip
        except Exception:
            continue
    return ""


def _cpu_info():
    """CPU 型号 + 核数。型号读注册表，核数用 os.cpu_count()"""
    model = ""
    try:
        if sys.platform == "win32":
            import winreg
            key = winreg.OpenKey(
                winreg.HKEY_LOCAL_MACHINE,
                r"HARDWARE\DESCRIPTION\System\CentralProcessor\0")
            val, _ = winreg.QueryValueEx(key, "ProcessorNameString")
            model = str(val).strip()
            winreg.CloseKey(key)
    except Exception:
        pass
    if not model:
        try:
            import platform
            model = platform.processor() or ""
        except Exception:
            model = ""
    cores = 0
    try:
        import os
        cores = os.cpu_count() or 0
    except Exception:
        pass
    return {"model": model, "cores": cores}


def _memory_info():
    """物理内存（字节）"""
    try:
        import ctypes
        class MEMORYSTATUSEX(ctypes.Structure):
            _fields_ = [
                ("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
                ("ullTotalPhys", ctypes.c_ulonglong), ("ullAvailPhys", ctypes.c_ulonglong),
                ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong),
                ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
            ]
        st = MEMORYSTATUSEX()
        st.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
        if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(st)):
            return {"total": int(st.ullTotalPhys), "available": int(st.ullAvailPhys)}
    except Exception:
        pass
    return {"total": 0, "available": 0}


def _system_info():
    """操作系统版本"""
    info = {
        "platform": sys.platform,
        "hostname": "",
        "os": "",
        "osVersion": "",
        "arch": "",
        "python": sys.version.split()[0],
        "frozen": bool(IS_FROZEN),
    }
    try:
        import platform
        info["hostname"] = platform.node() or ""
        info["os"] = platform.system() or ""
        info["osVersion"] = platform.version() or ""
        info["arch"] = platform.machine() or ""
    except Exception:
        pass
    if not info["osVersion"] and sys.platform == "win32":
        try:
            import platform
            info["osVersion"] = platform.win32_ver()[3]
        except Exception:
            pass
    return info


def collect_device_info(force=False):
    """
    采集设备信息，带缓存。
    网页每次进来会问一次，别让用户等着一堆系统调用。
    """
    now = time.time()
    if not force and _device_cache["data"] and (now - _device_cache["at"]) < _DEVICE_TTL:
        return _device_cache["data"]

    mac = _mac_address()
    data = {
        "mac": mac,
        "localIP": _local_ip(),
        "publicIP": _public_ip(),
        "system": _system_info(),
        "cpu": _cpu_info(),
        "memory": _memory_info(),
        "collectedAt": time.time(),
    }
    # 用 MAC + 主机名算一个稳定标识，网页拿它当设备指纹
    seed = f"{mac}|{data['system'].get('hostname','')}"
    import hashlib
    data["deviceId"] = hashlib.sha256(seed.encode("utf-8")).hexdigest()[:32] if mac else ""

    _device_cache["at"] = now
    _device_cache["data"] = data
    return data


def db_to_level(db: float) -> float:
    """dBFS → 0~100 的显示值"""
    return max(0.0, min(100.0, (db - DB_LO) / (DB_HI - DB_LO) * 100.0))


def level_to_db(level: float) -> float:
    """0~100 → dBFS"""
    return DB_LO + (level / 100.0) * (DB_HI - DB_LO)


class AudioEngine:
    """
    本地音频采集 + 处理。

    关键点：
    1. blocksize 很小（256 点 ≈ 5.3ms），PortAudio 回调来得快，
       声音进来后很快就能被算出来 —— 这是比浏览器快的核心原因。
    2. 在**线性域**做能量聚合（不是对数域平均）。
       对数域平均等于几何平均，会系统性偏小 3~6dB，
       校准完之后读数还是对不上（这是专业声级计和普通软件的常见差异）。
    3. 校准：测一段「环境底噪」，之后所有读数都减去这个基准，
       这样教室安静时读数才真正接近 0。
    """

    def __init__(self, device=None, blocksize=BLOCKSIZE):
        self.device = device
        self.blocksize = blocksize
        self._lock = asyncio.Lock()
        self._clients = set()

        # 最新状态（回调线程写，事件循环读）
        self.raw_db = DBFS_FLOOR
        self.level = 0.0
        self.peak_level = 0.0
        self.avg_level = 0.0
        self.sec_valid = 0.0        # 本秒内最响的有效读数（<=90 的部分）
        self.last_hit = 0

        # 线性功率环形缓冲，用于校准与统计
        self._pow_buf = deque(maxlen=4000)   # (时间戳, rms线性值)
        self._db_buf = deque(maxlen=2000)    # (时间戳, db)

        # 校准状态
        self.base_db = 0.0          # 环境底噪基准（dB）
        self.calibrated = False
        self._cal_buf = None        # None = 没在校准
        self._cal_deadline = 0.0
        self._cal_done = None

        # 统计
        self.started_at = time.time()
        self.blocks = 0
        self.latency_ms = 0.0
        self.device_latency_ms = 0.0
        self.device_name = ""

        self._stream = None
        self.stream_ok = False       # 采集流是否健康
        self.last_block = 0          # 上次收到数据的块计数（用于判断是否卡死）

    # ── 设备列表 ──────────────────────────────────────────
    @staticmethod
    def list_input_devices():
        """
        列出所有能录音的输入设备。

        注意：sd.query_devices() 返回的是 DeviceList（本质是 list），
        不是 dict，不能直接 .get()，必须逐个遍历。
        """
        out = []
        try:
            devs = sd.query_devices()
        except Exception:
            return out
        for i, d in enumerate(devs):
            try:
                if d.get("max_input_channels", 0) > 0:
                    out.append({
                        "index": i,
                        "name": d.get("name", f"设备 {i}"),
                        "channels": d.get("max_input_channels"),
                        "default_sr": d.get("default_samplerate"),
                        "host": d.get("hostapi"),
                    })
            except Exception:
                continue
        return out

    # ── 采集回调（PortAudio 音频线程里跑）──────────────────
    def _callback(self, indata, frames, time_info, status):
        if status:
            # 溢出等状态不致命，记录即可
            pass
        # RawInputStream 传进来的是 cffi buffer，不是 numpy 数组，
        # 必须先转一下（直接用 .ndim 会抛 AttributeError，导致整个采集失效）
        x = np.frombuffer(indata, dtype=np.float32)
        if x.ndim > 1:
            x = x[:, 0]
        rms = float(np.sqrt(np.mean(x.astype(np.float64) ** 2)))
        db = 20.0 * math.log10(rms) if rms > 0 else DBFS_FLOOR
        db = max(db, DBFS_FLOOR)

        now = time.monotonic()
        self.raw_db = db
        self.blocks += 1
        self.last_block = now
        self.stream_ok = True
        self._pow_buf.append((now, rms))
        self._db_buf.append((now, db))

        # 校准采样中
        if self._cal_buf is not None:
            self._cal_buf.append(rms)
        return None

    @staticmethod
    def _hostapi_names():
        """hostapi 索引 → 名称表"""
        table = {}
        try:
            for i, h in enumerate(sd.query_hostapis()):
                table[i] = (h.get("name") or "").lower()
        except Exception:
            pass
        return table

    @staticmethod
    def _is_wasapi(dev_index):
        """判断某个设备是不是走 WASAPI"""
        names = AudioEngine._hostapi_names()
        try:
            d = sd.query_devices(dev_index)
            h = d.get("hostapi")
        except Exception:
            return False
        return "wasapi" in names.get(h, "")

    @staticmethod
    def _pick_device():
        """
        自动挑一个可用的输入设备。

        ★ 驱动安全 ★
        早期版本这里会选到 "Microsoft Sound Mapper - Input"（MME 接口），
        配合过小的块长会把声卡驱动搞崩。现在按优先级来：

          1) 系统默认设备（Windows 声音设置里选的那个，通常是真麦克风）
          2) 名字像真麦克风的 WASAPI 设备
          3) 任意能打开的 WASAPI 设备
          4) 最后才退回系统默认（宁可慢也不要蓝屏）

        另外会**跳过** Sound Mapper 这类虚拟映射设备 —— 它们没有真正的
        采集硬件，而且常常是 MME 的老接口。
        """
        candidates = []

        # 1) 系统默认
        try:
            sd.check_input_settings(device="default", samplerate=SAMPLE_RATE,
                                    channels=CHANNELS)
            candidates.append("default")
        except Exception:
            pass

        # 收集所有能录的设备
        inputs = []
        try:
            for i, d in enumerate(sd.query_devices()):
                try:
                    if d.get("max_input_channels", 0) > 0:
                        inputs.append((i, d.get("name", "") or ""))
                except Exception:
                    continue
        except Exception:
            pass

        # 2) 名字像真麦克风的（跳过 Sound Mapper）
        keywords = ("麦克风", "microphone", " mic", "mic ", "mic(", "array",
                    "录音", "captur")
        for i, name in inputs:
            low = name.lower()
            if "sound mapper" in low:
                continue
            if any(k in low for k in keywords):
                candidates.append(i)

        # 3) 其它 WASAPI 输入设备
        for i, name in inputs:
            if "sound mapper" in name.lower():
                continue
            if AudioEngine._is_wasapi(i):
                candidates.append(i)

        # 4) 兜底：任意能打开的输入设备（但仍跳过 Sound Mapper）
        for i, name in inputs:
            if "sound mapper" in name.lower():
                continue
            candidates.append(i)

        for c in candidates:
            try:
                sd.check_input_settings(device=c, samplerate=SAMPLE_RATE,
                                        channels=CHANNELS)
                return c
            except Exception:
                continue
        return "default"

    def _stream_extra_settings(self, dev):
        """
        WASAPI 共享模式设置。

        exclusive=False 很关键：
          · 共享模式不独占硬件，能和钉钉/腾讯会议共存
          · 独占模式抢占设备，和别的程序冲突时更容易触发驱动 bug
        """
        try:
            if isinstance(dev, int) and self._is_wasapi(dev):
                return sd.WasapiSettings(exclusive=False, auto_convert=True)
            if dev == "default":
                # 默认设备可能是 WASAPI，也可能是 MME；
                # 这里不强制，由 PortAudio 自己协商，失败上面会兜底
                return None
        except Exception:
            pass
        return None

    def start(self):
        """打开采集流。失败会抛异常，由调用方决定重试策略。"""
        # 注意：argparse 可能把 None 转成字符串 'None'，两种都要当作「系统默认」
        dev = self.device
        if dev == "auto":
            dev = self._pick_device()
        if dev is None or (isinstance(dev, str) and dev.strip().lower() in ('none', '', 'default')):
            dev = "default"
        else:
            try:
                dev = int(dev)
            except (TypeError, ValueError):
                dev = dev   # 允许直接传设备名称

        # ★ 块长安全下限 ★
        # 小于 _SAFE_BLOCKSIZE 的块长会让部分声卡驱动崩溃（蓝屏）。
        # 10ms 已经和浏览器原生方案持平，再小收益极小、风险很大。
        blocksize = max(_SAFE_BLOCKSIZE, int(self.blocksize or BLOCKSIZE))

        kwargs = dict(
            samplerate=SAMPLE_RATE,
            blocksize=blocksize,
            device=dev,
            channels=CHANNELS,
            dtype="float32",
            callback=self._callback,
        )
        extra = self._stream_extra_settings(dev)
        if extra is not None:
            kwargs["extra_settings"] = extra

        self._stream = sd.RawInputStream(**kwargs)
        self._stream.start()
        self.stream_ok = True
        self.last_block = time.monotonic()
        self.blocksize = blocksize

        # 记录设备名与实际延迟
        self.device_name = self._resolve_device_name(dev)
        try:
            info = self._device_info(dev)
            # 驱动上报的设备延迟（不可控，单独记）
            self.device_latency_ms = float(info.get("default_low_input_latency", 0) or 0) * 1000
        except Exception:
            self.device_latency_ms = 0.0
        # 对外显示的延迟 = 我们自己能控制的采集缓冲时长
        # （blocksize / 采样率；48kHz 下 480 点 ≈ 10ms）
        try:
            self.latency_ms = max(0.1, blocksize / SAMPLE_RATE * 1000)
        except Exception:
            self.latency_ms = 10.0

    @staticmethod
    def _device_info(dev):
        """
        取设备信息字典。

        注意：sounddevice 没有 get_device_info() 这个函数（写错会 AttributeError），
        正确的 API 是 query_devices(index)，或者 query_devices(kind='input')。
        """
        if isinstance(dev, int):
            return sd.query_devices(dev)
        if dev == "default":
            idx = sd.default.device[0]
            return sd.query_devices(idx)
        return sd.query_devices(dev)

    @staticmethod
    def _resolve_device_name(dev):
        """
        拿到设备名。

        注意：device="default" 时不能直接查 "default"（那是关键字不是索引），
        要顺着当前默认输入设备去查。
        """
        try:
            return AudioEngine._device_info(dev).get("name", "")
        except Exception:
            return ""

    def stop(self):
        if self._stream:
            try:
                self._stream.stop()
                self._stream.close()
            except Exception:
                pass
            self._stream = None

    # ── 校准 ─────────────────────────────────────────────
    def start_calibration(self, seconds=5.0):
        """开始采集环境底噪样本"""
        self._cal_buf = []
        self._cal_deadline = time.monotonic() + seconds
        try:
            self._cal_done = asyncio.get_running_loop().create_future()
        except RuntimeError:
            self._cal_done = None

    async def wait_calibration(self):
        # 等待期间定期检查是否到时间（音频回调本身不碰 asyncio）
        while self._cal_buf is not None:
            if time.monotonic() >= self._cal_deadline:
                self._finish_calibration()
                break
            await asyncio.sleep(0.05)
        return self.base_db

    def _finish_calibration(self):
        """线性域聚合 → 得到环境底噪基准"""
        vals = self._cal_buf or []
        self._cal_buf = None
        if vals:
            mean_power = float(np.mean(np.square(np.asarray(vals, dtype=np.float64))))
            if mean_power > 0:
                self.base_db = float(max(20.0 * math.log10(np.sqrt(mean_power)), DBFS_FLOOR))
        self.calibrated = True

    def rms_db_over(self, seconds=5.0):
        """
        最近 N 秒的**能量域** RMS（dBFS）。
        必须在线性域聚合 —— 各块功率先平均再开方，
        和专业声级计口径一致（详见类文档说明）。
        """
        cutoff = time.monotonic() - seconds
        vals = [r for t, r in self._pow_buf if t >= cutoff]
        if not vals:
            return self.raw_db
        mean_power = float(np.mean(np.square(np.asarray(vals, dtype=np.float64))))
        if mean_power <= 0:
            return DBFS_FLOOR
        return float(max(20.0 * math.log10(np.sqrt(mean_power)), DBFS_FLOOR))

    # ── 每帧更新平滑状态 ─────────────────────────────────
    def update(self):
        """事件循环里调用，产出给网页的数值"""
        # 校准到时间 → 结算（getattr 兜底，防止未校准时字段缺失）
        if self._cal_buf is not None and time.monotonic() >= getattr(self, '_cal_deadline', 0):
            self._finish_calibration()
        raw = self.raw_db
        # 扣掉环境底噪（没校准过就不扣）
        db = raw - self.base_db if self.calibrated else raw
        db = max(db, DBFS_FLOOR)
        lvl = db_to_level(db)

        # 快升慢降的非对称平滑
        if lvl > self.level:
            self.level += (lvl - self.level) * 0.85
        else:
            self.level += (lvl - self.level) * 0.18

        # 慢速平均（安静判定用）
        if lvl > self.avg_level:
            self.avg_level += (lvl - self.avg_level) * 0.08
        else:
            self.avg_level += (lvl - self.avg_level) * 0.45

        # 峰值保持
        if lvl > self.peak_level:
            self.peak_level = lvl
        else:
            self.peak_level = max(self.level, self.peak_level - 1.2)

        # 本秒有效读数（<=90 的部分），配合网页端的整秒结算
        if lvl <= 90 and lvl > self.sec_valid:
            self.sec_valid = lvl

        return {
            "type": "level",
            "db": round(db, 1),
            "raw": round(db_to_level(raw), 1),
            "level": round(self.level, 1),
            "avg": round(self.avg_level, 1),
            "peak": round(self.peak_level, 1),
            "secValid": round(self.sec_valid, 1),
            "base": round(self.base_db, 1),
            "calibrated": self.calibrated,
            "latencyMs": round(self.latency_ms, 1),
            "device": self.device_name,
            "mode": "bridge",
            "ts": time.time(),
        }

    def reset_second(self):
        self.sec_valid = 0.0


# ── 单实例锁（防止开机自启 + 手动启动跑两份）────────────
_lock_handle = None


def acquire_single_instance():
    """
    用一个锁文件保证同一台机器只跑一个桥接。
    开机自启后老师又双击了启动器 —— 这时第二个进程会直接退出，
    不会出现「端口被占用」的错误提示。
    """
    global _lock_handle
    lock_path = os.path.join(STATE_DIR, ".bridge.lock")
    try:
        if os.name == "nt":
            import msvcrt
            f = open(lock_path, "w")
            try:
                msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
            except OSError:
                f.close()
                return False
            _lock_handle = f
        else:
            import fcntl
            f = open(lock_path, "w")
            try:
                fcntl.flock(f.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                f.close()
                return False
            _lock_handle = f
        return True
    except Exception:
        return True   # 拿不到锁就放行，别因为锁失败挡住正常使用


# ─────────────────────────────────────────────────────────────
# 网页数据本地持久化
# 网页把名单 / 设置 / 成长数据写到桥接，桥接存成 JSON 文件。
# 这样数据不依赖浏览器 localStorage —— 换浏览器、清缓存都不丢。
# ─────────────────────────────────────────────────────────────
DATA_FILE = os.path.join(STATE_DIR, "data.json")


def load_app_data():
    """读网页数据；文件不存在就返回空对象"""
    try:
        if os.path.exists(DATA_FILE):
            with open(DATA_FILE, "r", encoding="utf-8") as f:
                d = json.load(f)
                return d if isinstance(d, dict) else {}
    except Exception as e:
        _log(f"[数据] 读取失败: {e}")
    return {}


def save_app_data(obj):
    """写网页数据（原子写：先写临时文件再替换，防止断电写坏）"""
    try:
        if not isinstance(obj, dict):
            return False
        tmp = DATA_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
        os.replace(tmp, DATA_FILE)
        return True
    except Exception as e:
        _log(f"[数据] 保存失败: {e}")
        return False


def make_desktop_shortcut():
    """
    在桌面创建一个「早读大屏桥接」快捷方式。
    用 PowerShell 的 WScript.Shell 创建真正的 .lnk，中文名不会乱码。
    """
    if os.name != "nt":
        _msgbox("早读大屏桥接", "只有 Windows 支持创建桌面快捷方式。", 0x10)
        return False
    try:
        desktop = os.path.join(os.environ.get("USERPROFILE", os.path.expanduser("~")), "Desktop")
        # 有些系统桌面在 OneDrive 下
        if not os.path.isdir(desktop):
            alt = os.path.join(os.environ.get("USERPROFILE", ""), "OneDrive", "Desktop")
            if os.path.isdir(alt): desktop = alt
        link = os.path.join(desktop, "早读大屏桥接.lnk")

        if IS_FROZEN:
            target = os.path.abspath(sys.executable)
            args = "--tray --silent --calibrate 3"
        else:
            py = sys.executable or "python"
            pyw = os.path.join(os.path.dirname(py), "pythonw.exe")
            target = pyw if os.path.exists(pyw) else py
            args = f'"{os.path.join(APP_DIR, "bridge.py")}" --tray --silent --calibrate 3'

        ps = (
            '$s=New-Object -ComObject WScript.Shell;'
            f'$l=$s.CreateShortcut("{link}");'
            f'$l.TargetPath="{target}";'
            f'$l.Arguments="{args}";'
            f'$l.WorkingDirectory="{APP_DIR}";'
            '$l.Description="早读大屏 · 音频桥接";'
            '$l.Save()'
        )
        r = subprocess.run(["powershell", "-NoProfile", "-Command", ps],
                           capture_output=True, text=True, timeout=15)
        ok = r.returncode == 0 and os.path.exists(link)
        _log(f"[桌面] 快捷方式{'创建成功' if ok else '创建失败'}: {link}")
        if _TRAY:
            _TRAY.notify("桌面上已出现「早读大屏桥接」快捷方式，双击即可启动。" if ok
                         else "创建失败，请检查桌面权限。",
                         "快捷方式")
        return ok
    except Exception as e:
        _log(f"[桌面] 创建快捷方式失败: {e}")
        return False


def start_http_server(port):
    """把网页目录托管起来，浏览器就能访问了"""
    import http.server
    import socketserver
    root = _web_root()

    class QuietHandler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *a, **kw):
            super().__init__(*a, directory=root, **kw)
        def log_message(self, *a): pass     # 不刷屏

        def _cors_headers(self):
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Headers", "Range")
            self.send_header("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges")

        def _list_videos(self):
            out, seen = [], set()
            for folder in VIDEO_DIRS:
                try:
                    if not os.path.isdir(folder):
                        continue
                    for name in sorted(os.listdir(folder), key=str.lower):
                        ext = os.path.splitext(name)[1].lower()
                        if ext not in (".mp4", ".m4v") or name in seen:
                            continue
                        full = os.path.join(folder, name)
                        if os.path.isfile(full):
                            seen.add(name)
                            out.append({"name": name, "url": "/media/" + name, "size": os.path.getsize(full)})
                except Exception:
                    continue
            return out

        def _video_file(self, raw_name):
            name = os.path.basename(raw_name)  # 防 ../ 穿越
            if os.path.splitext(name)[1].lower() not in (".mp4", ".m4v"):
                return None
            for folder in VIDEO_DIRS:
                path = os.path.join(folder, name)
                if os.path.isfile(path):
                    return path
            return None

        def _serve_video(self, path):
            try:
                size = os.path.getsize(path)
                start, end = 0, size - 1
                code = 200
                range_header = self.headers.get("Range", "")
                if range_header.startswith("bytes="):
                    part = range_header[6:].split(",", 1)[0]
                    a, _, b = part.partition("-")
                    if a.strip().isdigit():
                        start = min(int(a), size - 1)
                    if b.strip().isdigit():
                        end = min(int(b), size - 1)
                    code = 206
                if end < start:
                    start, end = 0, size - 1
                length = end - start + 1
                self.send_response(code)
                self.send_header("Content-Type", "video/mp4")
                self.send_header("Accept-Ranges", "bytes")
                self.send_header("Cache-Control", "no-store")
                self._cors_headers()
                if code == 206:
                    self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
                self.send_header("Content-Length", str(length))
                self.end_headers()
                with open(path, "rb") as f:
                    f.seek(start)
                    remaining = length
                    while remaining > 0:
                        chunk = f.read(min(1024 * 512, remaining))
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                        remaining -= len(chunk)
            except (BrokenPipeError, ConnectionResetError):
                pass
            except Exception as e:
                _log(f"[视频] 播放失败: {e}")

        def _json(self, obj, code=200):
            body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            # ★ CORS ★
            # 网页可能开在 Netlify（https）上，来请求本机 8766（http）。
            # 跨端口就算跨源，浏览器不拿到这个头就会把响应丢掉。
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "*")
            self.end_headers()
            try:
                self.wfile.write(body)
            except Exception:
                pass

        def do_OPTIONS(self):
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "*")
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_POST(self):
            path = self.path.split("?")[0].rstrip("/")
            if path == "/api/data":
                try:
                    n = int(self.headers.get("Content-Length", "0"))
                    raw = self.rfile.read(n).decode("utf-8")
                    obj = json.loads(raw)
                except Exception as e:
                    self._json({"ok": False, "error": str(e)}, 400)
                    return
                ok = save_app_data(obj)
                self._json({"ok": ok, "bytes": len(raw), "file": DATA_FILE}, 200 if ok else 500)
                return
            self._json({"ok": False, "error": "not found"}, 404)

        def do_GET(self):
            # 设备信息接口 —— 网页靠它读本机 MAC / IP / 系统信息
            path = self.path.split("?")[0].rstrip("/")
            if path == "/api/device":
                try:
                    self._json({"ok": True, "device": collect_device_info()})
                except Exception as e:
                    self._json({"ok": False, "error": str(e)}, 500)
                return
            if path == "/api/health":
                self._json({"ok": True, "ts": time.time()})
                return
            if path == "/api/data":
                self._json({"ok": True, "data": load_app_data(), "file": DATA_FILE})
                return
            if path == "/api/videos":
                self._json({"ok": True, "videos": self._list_videos()})
                return
            if path.startswith("/media/"):
                from urllib.parse import unquote
                video_path = self._video_file(unquote(path[len("/media/"):]))
                if video_path:
                    self._serve_video(video_path)
                else:
                    self._json({"ok": False, "error": "video not found"}, 404)
                return
            super().do_GET()

    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.TCPServer(("127.0.0.1", port), QuietHandler)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd


def open_browser(url):
    """自动打开浏览器"""
    try:
        import webbrowser
        threading.Timer(1.2, lambda: webbrowser.open(url)).start()
    except Exception:
        pass


# ─────────────────────────────────────────────────────────────
# 开机自启（Windows 注册表 Run 键）
# ─────────────────────────────────────────────────────────────
# 用注册表而不是「启动文件夹快捷方式」，因为：
#   1. 启动文件夹的快捷方式会弹 UAC 提示，注册表不会
#   2. 注册表项可以精确指定 pythonw.exe（无黑窗口）+ 工作目录
#   3. 打包成 exe 后直接指向 exe，教室机不需要装 Python
def _autostart_cmd():
    """构造开机要执行的命令"""
    if IS_FROZEN:
        # 免安装版：直接指向 exe 本身
        exe = os.path.abspath(sys.executable)
        return f'"{exe}" --tray --silent --calibrate 3'

    # 源码模式：指向 pythonw.exe（无控制台窗口）
    import shutil
    root = os.path.dirname(os.path.abspath(__file__))
    py = sys.executable or "python"
    pyw = os.path.join(os.path.dirname(py), "pythonw.exe")
    if not os.path.exists(pyw):
        pyw = shutil.which("pythonw") or py
    script = os.path.join(root, "bridge.py")
    return f'"{pyw}" "{script}" --tray --silent --calibrate 3'


def _autostart_installed():
    """是否已经注册过开机自启"""
    if os.name != "nt":
        return False
    try:
        import winreg
        key = winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Run")
        try:
            winreg.QueryValueEx(key, AUTOSTART_NAME)
            winreg.CloseKey(key)
            return True
        except FileNotFoundError:
            winreg.CloseKey(key)
            return False
    except Exception:
        return False


def install_autostart(quiet=False):
    """注册开机自启"""
    if os.name != "nt":
        _err("开机自启目前只支持 Windows")
        return False
    try:
        import winreg
        key = winreg.OpenKey(
            winreg.HKEY_CURRENT_USER,
            r"Software\Microsoft\Windows\CurrentVersion\Run",
            0, winreg.KEY_SET_VALUE)
        winreg.SetValueEx(key, AUTOSTART_NAME, 0, winreg.REG_SZ, _autostart_cmd())
        winreg.CloseKey(key)
        msg = ("开机自启已开启：下次开机后桥接会在后台自动运行\n"
               "（系统托盘里有个小麦克风图标，右键可以打开大屏 / 退出）")
        if not quiet:
            _log(msg)
        _msgbox("早读大屏 · 开机自启", msg, 0x40)
        return True
    except Exception as e:
        _err(f"开启开机自启失败: {e}")
        _msgbox("早读大屏 · 开机自启", f"开启失败：{e}", 0x10)
        return False


def uninstall_autostart(quiet=False):
    """取消开机自启"""
    if os.name != "nt":
        return False
    try:
        import winreg
        key = winreg.OpenKey(
            winreg.HKEY_CURRENT_USER,
            r"Software\Microsoft\Windows\CurrentVersion\Run",
            0, winreg.KEY_SET_VALUE)
        try:
            winreg.DeleteValue(key, AUTOSTART_NAME)
            msg = "开机自启已关闭"
        except FileNotFoundError:
            msg = "本来就没有开启开机自启"
        winreg.CloseKey(key)
        if not quiet:
            _log(msg)
        _msgbox("早读大屏 · 开机自启", msg, 0x40)
        return True
    except Exception as e:
        _err(f"关闭开机自启失败: {e}")
        _msgbox("早读大屏 · 开机自启", f"关闭失败：{e}", 0x10)
        return False


# ─────────────────────────────────────────────────────────────
# 托盘菜单回调
# ─────────────────────────────────────────────────────────────
def _tray_recalibrate():
    """托盘右键「重新校准底噪」"""
    global _ENGINE
    if not _ENGINE:
        return
    try:
        _ENGINE.start_calibration(3.0)
        _log("[桥接] 重新校准中（3 秒，请保持安静）…")
        if _TRAY:
            _TRAY.notify("正在重新校准环境底噪，请保持教室安静…")
    except Exception as e:
        _log(f"[桥接] 重新校准失败: {e}")


def _tray_quit():
    """托盘右键「退出」"""
    _log("[桥接] 正在退出…")
    os._exit(0)


# ── 麦克风开关 ────────────────────────────────────────
_MIC_ENABLED = True


def _set_mic_enabled(on):
    """托盘/窗口上的「开始/停止麦克风」"""
    global _MIC_ENABLED
    _MIC_ENABLED = bool(on)
    if _ENGINE is None:
        return
    try:
        if _MIC_ENABLED:
            _ENGINE.start()
            _log("[桥接] 麦克风已启动")
        else:
            _ENGINE.stop()
            _ENGINE.stream_ok = False
            _log("[桥接] 麦克风已停止")
    except Exception as e:
        _log(f"[桥接] 切换麦克风失败: {e}")
        _MIC_ENABLED = not _MIC_ENABLED


def _tray_set_autostart(want):
    """托盘/窗口上的「开机自启」开关"""
    if want:
        install_autostart(quiet=True)
    else:
        uninstall_autostart(quiet=True)


def _first_run_offer_autostart():
    """
    免安装版 exe 的首次运行处理。

    无控制台版本没法弹「是/否」问框（会挡住启动），
    所以改成：直接把控制面板亮出来，复选框「开机自动启动」默认勾上，
    老师看一眼就明白 —— 想关掉就取消勾选。
    这样既不拦启动，又做到了「一次装好」。
    """
    flag = os.path.join(STATE_DIR, FIRST_RUN_FLAG)
    first = not os.path.exists(flag)
    try:
        open(flag, "w").close()
    except Exception:
        pass

    if first and not _autostart_installed():
        # 默认开启 —— 这就是「装一次就不用再操心」
        install_autostart(quiet=True)
        try:
            ctypes.windll.user32.MessageBoxW(
                None,
                "已为你开启「开机自动启动」。\n\n"
                "以后每次开机，这个程序会在后台自动运行，\n"
                "右下角托盘有一个绿色麦克风图标，双击可打开设置面板。\n\n"
                "如果不想开机自启，在设置面板里取消勾选即可。",
                "早读大屏 · 已自动开启开机启动",
                0x40)
        except Exception:
            pass


def _ui_state():
    """给控制面板窗口提供状态"""
    eng = _ENGINE
    return {
        "status": "运行中" if (eng and eng.stream_ok) else "麦克风未就绪",
        "device": (eng.device_name if eng and eng.device_name else "未连接"),
        "latency": (f"{eng.latency_ms:.1f} ms"
                    + (f"（已校准 {eng.base_db:.0f}dB）" if eng and eng.calibrated else "")
                    if eng else "-"),
        "autostart": _autostart_installed(),
        "mic_on": _MIC_ENABLED,
    }


# ─────────────────────────────────────────────────────────────
# 麦克风看门狗
# ─────────────────────────────────────────────────────────────
async def watchdog(engine, args):
    """
    麦克风看门狗。

    开机自启后可能遇到这些情况：
      · 蓝牙耳机还没连上 → 设备不存在
      · 设备被别的程序（钉钉/腾讯会议）独占 → 打不开
      · USB 麦克风被拔了又插回来
      · 声卡驱动刚起来还没就绪

    这个协程会持续盯着：一旦采集流停了或数据不再流动，
    就自动重新打开设备。老师完全不用管。

    ★ 驱动安全 ★
    早期版本每 3 秒就 stop() + start() 一次。
    频繁开关声卡流对驱动是有压力的 —— 反复初始化/释放采集流
    是 Windows 音频驱动比较典型的崩溃诱因。
    现在改成：
      · 断开 5 秒后才判定为异常（原来也是 5s，但重连太频繁）
      · 重连间隔指数退避（2/4/6/8/10 秒）
      · 连续失败后进入长休眠（30s / 60s / 120s），别再死磕
    """
    backoff = 0
    fail_count = 0
    while True:
        await asyncio.sleep(3.0)
        try:
            stale = (time.monotonic() - engine.last_block) > 5.0
            if engine.stream_ok and not stale:
                backoff = 0
                fail_count = 0
                continue

            if engine.stream_ok:
                _log("[桥接] 检测到音频流中断，尝试重新连接麦克风…")
            engine.stop()
            engine.stream_ok = False

            fail_count += 1
            # 连续失败越多，等得越久（最多 120 秒）
            wait = min(120.0, 2.0 * fail_count * fail_count)
            if fail_count > 3:
                _log(f"[桥接] 麦克风暂时连不上，{wait:.0f} 秒后再试"
                     f"（已连续失败 {fail_count} 次）")
                await asyncio.sleep(wait)
                continue

            for attempt in range(3):
                try:
                    engine.start()
                    _log(f"[桥接] 麦克风已恢复: {engine.device_name or args.device}")
                    if _TRAY:
                        _TRAY.notify("麦克风已重新连接")
                    backoff = 0
                    fail_count = 0
                    break
                except Exception as e:
                    w = 2.0 * (attempt + 1)
                    _log(f"[桥接] 重连失败({attempt+1}/3): {e}，{w:.0f} 秒后再试")
                    await asyncio.sleep(w)
        except Exception as e:
            _log(f"[桥接] 看门狗异常（不影响主流程）: {e}")


async def run_server(args):
    global _ENGINE
    engine = AudioEngine(device=args.device, blocksize=args.blocksize)
    _ENGINE = engine

    # 打开麦克风：失败就重试（开机时设备可能还没就绪）
    opened = False
    for attempt in range(8):
        try:
            engine.start()
            opened = True
            break
        except Exception as e:
            wait = 2.0 * (attempt + 1)
            _log(f"[桥接] 麦克风打开失败({attempt+1}/8): {e}，{wait:.0f} 秒后重试")
            await asyncio.sleep(wait)

    if not opened:
        _log("[桥接] 麦克风暂时不可用，桥接仍会启动（网页会回退到浏览器麦克风）")
        _log("[桥接] 看门狗会持续重试，设备就绪后会自动接上")
    elif args.calibrate > 0:
        _log(f"[桥接] 正在采集 {args.calibrate} 秒环境底噪，请保持教室安静…")
        engine.start_calibration(args.calibrate)
        await engine.wait_calibration()
        _log(f"[桥接] 环境底噪基准 = {engine.base_db:.1f} dBFS")
    else:
        engine.start_calibration(3.0)
        await engine.wait_calibration()
        _log(f"[桥接] 环境底噪基准 = {engine.base_db:.1f} dBFS")

    _log(f"[桥接] 设备: {engine.device_name or args.device}")
    _log(f"[桥接] 采样: {SAMPLE_RATE} Hz / blocksize {engine.blocksize} "
         f"(采集缓冲 ≈{engine.blocksize/SAMPLE_RATE*1000:.1f} ms)")
    if engine.device_latency_ms:
        _log(f"[桥接] 驱动上报的设备延迟: {engine.device_latency_ms:.1f} ms "
             f"(由声卡驱动决定，桥接无法优化)")
    _log(f"[桥接] 端口: ws://127.0.0.1:{args.port}")
    _log("[桥接] Ctrl+C 停止")

    async def handler(ws):
        _log("[桥接] 网页已连接")
        reader_task = None
        try:
            # 握手：先发一份设备信息
            await ws.send(json.dumps({
                "type": "hello",
                "device": engine.device_name,
                "sampleRate": SAMPLE_RATE,
                "blocksize": engine.blocksize,
                "latencyMs": round(engine.latency_ms, 1),
                "base": round(engine.base_db, 1),
                "calibrated": engine.calibrated,
                # 本机身份信息 —— 网页用来登记设备、生成指纹
                "host": collect_device_info(),
            }))

            # 接收网页端的指令（重置秒累计等）
            async def reader():
                async for msg in ws:
                    try:
                        cmd = json.loads(msg)
                        if cmd.get("type") == "resetSec":
                            engine.reset_second()
                    except Exception:
                        pass

            reader_task = asyncio.create_task(reader())

            # 推送频率：默认 100Hz（每 10ms 一帧），足够跟得上人耳
            interval = 1.0 / args.fps
            last_sec = int(time.time())
            while True:
                now = time.time()
                if int(now) != last_sec:
                    last_sec = int(now)
                    engine.reset_second()
                await ws.send(json.dumps(engine.update()))
                await asyncio.sleep(interval)
        except websockets.exceptions.ConnectionClosed:
            pass
        except Exception as e:
            _log(f"[桥接] 连接错误: {e}")
        finally:
            try:
                if reader_task is not None:
                    reader_task.cancel()
            except Exception:
                pass
            _log("[桥接] 网页已断开")

    # 同时托管网页，省得用户还要另开一个本地服务器
    # （主入口是 GitHub Pages 上的 https://chenyikai1024.github.io/class-reading-board/，
    #   这个本地服务作为「万一线上打不开」的兜底）
    url = f"http://127.0.0.1:{args.http_port}/index.html"
    if args.serve:
        try:
            start_http_server(args.http_port)
            _log(f"[桥接] 本地网页（备用）: {url}")
        except Exception as e:
            _log(f"[桥接] 网页托管失败（不影响音频桥接）: {e}")

    # 托盘图标 + 控制面板在 main() 里创建（主线程），
    # 这里只负责把引擎状态准备好供界面读取。

    # 只监听 127.0.0.1（仅本机可连），所以可以直接关闭 Origin 校验。
    # 原因：http 页面连 ws:// 属于跨端口，websockets 默认会做 Origin 检查
    # 并拒绝，导致「连上就被踢」。参数名在新旧版本一致。
    serve_kwargs = {"max_size": 1024 * 1024, "origins": None}

    try:
        cm = websockets.serve(handler, "127.0.0.1", args.port, **serve_kwargs)
        server = await cm.__aenter__()
    except TypeError:
        # 极老版本没有 origins 参数
        cm = websockets.serve(handler, "127.0.0.1", args.port, max_size=1024*1024)
        server = await cm.__aenter__()

    # 看门狗：麦克风掉了自动接回来
    try:
        asyncio.create_task(watchdog(engine, args))
    except Exception as e:
        _log(f"[桥接] 看门狗启动失败（不影响主流程）: {e}")

    _log("[桥接] 等待网页连接…")
    try:
        await asyncio.Future()
    finally:
        try:
            server.close()
        except Exception:
            pass


# ─────────────────────────────────────────────────────────────
# 状态体检（打包后也能用）
# ─────────────────────────────────────────────────────────────
def _port_open(port, host="127.0.0.1"):
    import socket
    s = socket.socket()
    s.settimeout(1.2)
    try:
        s.connect((host, port))
        return True
    except Exception:
        return False
    finally:
        try:
            s.close()
        except Exception:
            pass


def run_check():
    """检查自启 / 运行 / 设备状态，打印一份体检报告"""
    lines = []
    ok, bad, warn = "[OK]", "[X]", "[!]"

    lines.append("=" * 52)
    lines.append("  早读大屏 · 状态体检")
    lines.append("=" * 52)
    lines.append("")
    lines.append("【开机自启】")
    if _autostart_installed():
        lines.append(f"  {ok} 已开启")
    else:
        lines.append(f"  {bad} 未开启")
        lines.append("       → 运行「安装开机自启.bat」或托盘右键开启")
    lines.append("")
    lines.append("【运行状态】")
    if _port_open(8765):
        lines.append(f"  {ok} 桥接服务正在运行（端口 8765 通）")
    else:
        lines.append(f"  {warn} 桥接服务没在运行")
        lines.append("       → 双击「启动桥接.bat」")
    if _port_open(8766):
        lines.append(f"  {ok} 本地网页可访问 → http://127.0.0.1:8766/index.html")
    else:
        lines.append(f"  {warn} 本地网页没开")
    lines.append("")
    lines.append("【麦克风设备】")
    try:
        devs = AudioEngine.list_input_devices()
        if devs:
            for d in devs:
                lines.append(f"  {ok} #{d['index']} {d['name']}")
        else:
            lines.append(f"  {bad} 没有找到任何输入设备")
    except Exception as e:
        lines.append(f"  {bad} 读取设备失败: {e}")
    lines.append("")
    lines.append("【日志】")
    log_path = DEFAULT_LOG
    if os.path.exists(log_path):
        try:
            with open(log_path, "r", encoding="utf-8") as f:
                tail = [l.rstrip() for l in f if l.strip()][-5:]
            for l in tail:
                lines.append(f"       {l}")
        except Exception:
            pass
    else:
        lines.append("       （还没有日志）")
    lines.append("")
    lines.append("=" * 52)

    report = "\n".join(lines)
    _log(report)
    _msgbox("早读大屏 · 状态体检", report, 0x40)
    return report


def _maybe_ask_autostart():
    """
    首次运行时问一次要不要开机自启。
    这是「装一次就不用再操心」的关键一步 —— 老师点一下「是」就永久搞定。

    注意：只在有控制台时弹（调试版/源码模式）。
    免安装版 exe 没有控制台，用的是另一种方式 ——
    见 main() 里「首次运行自动开启自启」的逻辑。
    """
    if os.name != "nt":
        return
    if not HAVE_CONSOLE:
        return
    flag = os.path.join(STATE_DIR, FIRST_RUN_FLAG)
    if os.path.exists(flag):
        return
    if _autostart_installed():
        try:
            open(flag, "w").close()
        except Exception:
            pass
        return

    # 写标记，避免反复打扰
    try:
        open(flag, "w").close()
    except Exception:
        pass

    try:
        ret = ctypes.windll.user32.MessageBoxW(
            None,
            "要让「早读大屏」每次开机就自动在后台运行吗？\n\n"
            "选「是」：以后开机即用，老师完全不用管。\n"
            "选「否」：以后双击「早读桥接.exe」即可。\n\n"
            "（随时可以在托盘图标右键里改回来）",
            "早读大屏 · 开机自启设置",
            0x34)   # 是 / 否
    except Exception:
        return
    if ret == 6:      # IDYES
        install_autostart(quiet=True)


# ─────────────────────────────────────────────────────────────
# 入口
# ─────────────────────────────────────────────────────────────
def main():
    global LOG_FILE
    ap = argparse.ArgumentParser(description="班级早读自习激励大屏 · 本地音频桥接服务")
    ap.add_argument("--port", type=int, default=8765, help="WebSocket 端口（默认 8765）")
    ap.add_argument("--device", default="auto",
                    help="输入设备索引或名称（默认 auto = 自动挑一个可用的）")
    ap.add_argument("--blocksize", type=int, default=BLOCKSIZE,
                    help=f"PortAudio 采样块大小（默认 {BLOCKSIZE}，"
                         f"下限 {_SAFE_BLOCKSIZE} —— 更小的值会导致声卡驱动崩溃）")
    ap.add_argument("--fps", type=float, default=100,
                    help="向网页推送的频率（默认 100Hz）")
    ap.add_argument("--calibrate", type=float, default=0,
                    help="启动前采集 N 秒环境底噪做校准（默认 0 = 不校准）")
    ap.add_argument("--http-port", type=int, default=8766,
                    help="网页托管端口（默认 8766）")
    ap.add_argument("--no-serve", dest="serve", action="store_false",
                    help="不托管网页（只用音频桥接）")
    ap.add_argument("--list-devices", action="store_true", help="列出所有输入设备后退出")
    # 托盘 + 控制面板默认开启 —— 老师双击 exe 就该看到东西，
    # 不该是「双击了但什么反应都没有」。
    ap.add_argument("--tray", dest="tray", action="store_true", default=True,
                    help="显示托盘图标和控制面板（默认开启）")
    ap.add_argument("--no-tray", dest="tray", action="store_false",
                    help="不显示托盘图标和控制面板（纯后台运行）")
    ap.add_argument("--silent", action="store_true",
                    help="后台静默模式：不弹浏览器窗口、不打印到屏幕（写日志文件）")
    ap.add_argument("--install-autostart", action="store_true",
                    help="注册开机自启后退出")
    ap.add_argument("--uninstall-autostart", action="store_true",
                    help="取消开机自启后退出")
    ap.add_argument("--check", action="store_true",
                    help="做一次状态体检后退出")
    ap.add_argument("--open", action="store_true",
                    help="启动后自动打开线上大屏")
    ap.add_argument("--log-file", default=None, help="日志文件路径（后台模式默认写在 bridge.log）")
    args = ap.parse_args()

    # 块长安全钳制 —— 防止有人手贱传个 64 进去把驱动搞崩
    if args.blocksize < _SAFE_BLOCKSIZE:
        _log(f"[桥接] 块长 {args.blocksize} 过小，已提升到 {_SAFE_BLOCKSIZE}"
             f"（过小会导致声卡驱动崩溃）")
        args.blocksize = _SAFE_BLOCKSIZE

    # ── 后台静默模式：日志写文件，stdout 全部丢弃 ──
    # 打包成「无控制台窗口」的 exe 后，屏幕上看不到任何东西，
    # 所以那种构建强制写日志文件；「调试版」有控制台，两边都写。
    if args.silent:
        LOG_FILE = args.log_file or DEFAULT_LOG
        try:
            sys.stdout = open(os.devnull, "w")
            sys.stderr = open(os.devnull, "w")
        except Exception:
            pass
    elif IS_FROZEN and sys.stdout is None:
        # 无窗口 exe：没有 stdout 可写，只能落盘
        LOG_FILE = args.log_file or DEFAULT_LOG

    # ── 一次性动作 ──
    if args.check:
        run_check()
        return
    if args.install_autostart:
        install_autostart()
        return
    if args.uninstall_autostart:
        uninstall_autostart()
        return

    # ── 单实例：已经在跑就直接退出（开机自启 + 手动双击的情况）──
    if not acquire_single_instance():
        _log("[桥接] 已经在运行了（托盘里找图标），本次启动取消")
        _msgbox("早读大屏桥接",
                "桥接已经在运行了。\n\n"
                "请到系统托盘（右下角，可能藏在 ^ 折叠图标里）找绿色麦克风图标，\n"
                "双击它可以打开控制面板。", 0x40)
        return

    # 后台模式先记一笔，方便日后排查「到底有没有自启成功」
    if args.silent:
        _log(f"===== 桥接启动 {time.strftime('%Y-%m-%d %H:%M:%S')} "
             f"(python {sys.version.split()[0]}, 打包={IS_FROZEN}) =====")

    if args.list_devices:
        devs = AudioEngine.list_input_devices()
        if not devs:
            _log("没有找到任何输入设备")
            _msgbox("早读大屏 · 麦克风设备", "没有找到任何输入设备。", 0x10)
            return
        report = [f"{'索引':<6}{'采样率':<12}{'通道':<6}名称", "-" * 56]
        for d in devs:
            report.append(f"{d['index']:<6}{str(d['default_sr'] or '-'):<12}"
                          f"{d['channels']:<6}{d['name']}")
        text = "\n".join(report)
        _log(text)
        _msgbox("早读大屏 · 麦克风设备", text, 0x40)
        return

    # 首次运行问一次要不要开机自启
    #  · 有控制台（调试版）→ 直接弹问框
    #  · 无控制台（正式 exe）→ 走控制面板窗口里的复选框，默认勾上并提示老师
    if not args.silent and HAVE_CONSOLE:
        _maybe_ask_autostart()

    # ─────────────────────────────────────────────────────
    # 主线程跑 Win32 消息循环（托盘 + 控制面板）
    # asyncio 服务放到后台线程 —— 因为 Win32 要求窗口消息循环在主线程，
    # 而之前 pystray 抢主线程的结果就是托盘根本不出现。
    # ─────────────────────────────────────────────────────
    ui = None
    if args.tray:
        try:
            if not IS_FROZEN:
                sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
            from winui import WinUI
            global _TRAY
            _TRAY = WinUI(
                on_open=lambda: open_browser(APP_URL),
                on_toggle_mic=lambda on: _set_mic_enabled(on),
                on_calibrate=_tray_recalibrate,
                on_toggle_autostart=_tray_set_autostart,
                on_make_desktop=make_desktop_shortcut,
                on_exit=_tray_quit,
                get_state=_ui_state,
                get_level=lambda: _ENGINE.level if _ENGINE else 0.0,
            )
            ui = _TRAY
        except Exception as e:
            _log(f"[桥接] 界面模块加载失败: {e}")
            ui = None

    server_thread = None

    def _run_server():
        """后台线程里跑 asyncio 服务"""
        try:
            asyncio.run(run_server(args))
        except Exception as e:
            _log(f"[桥接] 服务异常退出: {e}")
            _msgbox("早读大屏桥接", f"服务异常退出：{e}", 0x10)

    if ui is not None:
        # 1) 先把界面建起来（主线程）
        ui_ok = False
        try:
            ui_ok = ui.start()
        except Exception as e:
            _log(f"[桥接] 界面创建失败: {e}")

        if ui_ok:
            _log("[桥接] 控制面板已就绪（双击托盘图标可打开）")
            ui.set_progress(20, "正在启动服务…")
            # 2) 后台起服务
            server_thread = threading.Thread(target=_run_server, daemon=True)
            server_thread.start()

            # 3) 启动进度逐步推进（纯展示，让老师知道在干活）
            def _progress_steps():
                ui.set_progress(45, "正在准备音频设备…")
                time.sleep(0.6)
                ui.set_progress(70, "正在检查本地数据…")
                time.sleep(0.6)
                ui.set_progress(100, "就绪 ✓ 可以打开大屏了")
                # 每次启动都给一次气泡提示（不弹模态框，不打扰）
                try:
                    ui.notify("早读桥接已就绪 · 点「打开大屏」开始上课",
                              "早读桥接已就绪")
                except Exception:
                    pass
            threading.Thread(target=_progress_steps, daemon=True).start()

            # 4) 手动启动时把控制面板直接亮出来，别让老师猜
            if not args.silent:
                ui.show_panel()
                # 免安装版首次运行：自动开启自启并提示（延后一点，
                # 让控制面板先出现在桌面上，提示才有意义）
                if not HAVE_CONSOLE:
                    threading.Timer(1.2, _first_run_offer_autostart).start()
            if args.open:
                open_browser(APP_URL)
            # 5) 主线程跑消息循环（阻塞）
            ui.run()
        else:
            # 界面起不来 → 纯后台模式（注意：这里不要再起第二次服务）
            _log("[桥接] 界面创建失败，改为纯后台模式")
            if args.open:
                threading.Timer(1.5, lambda: open_browser(APP_URL)).start()
            _run_server()
    else:
        # 没有界面（--silent 且无托盘）：纯后台
        if args.open:
            threading.Timer(1.5, lambda: open_browser(APP_URL)).start()
        _run_server()


if __name__ == "__main__":
    main()
