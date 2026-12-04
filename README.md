# 班级早读自习激励大屏

> 🏫 由**温州市实验中学教育集团府东分校 2026 级 7 班 陈奕铠**制作
> 纯前端静态站点 · Supabase（云端数据）· Netlify（托管）· 可选本地音频桥接（低延迟）

一个给小学 / 初中老师用的**课堂大屏**：早读时用声音"种树"，自习时用安静度"攒星星"，
点名时点一下名字就记完成，全班一起看着屏幕，纪律和参与度都看得见。

🔗 **在线体验**：<https://chenyikai.netlify.app/>

---

## 📸 界面一览

| 早读种树 | 自习星空 |
|---|---|
| ![早读种树](docs/images/early-reading-tree.png) | ![自习星空](docs/images/self-study-sky.png) |

| 任务点名 | 班级小树林 |
|---|---|
| ![任务点名](docs/images/task-rollcall.png) | ![班级小树林](docs/images/class-forest.png) |

还有：🌲 [班级小树林（长大后）](docs/images/forest-grown.png) · ⚙️ [设置页](docs/images/settings.png) · 🖥️ [大屏模式](docs/images/bigscreen.png) · 🎤 [低延迟麦克风](docs/images/mic-low-latency.png)

---

## ✨ 四个模块

| 模块 | 玩法 | 给孩子看的反馈 |
|---|---|---|
| 🌳 **早读种树** | 开启麦克风后开始早读，声音达到目标值就累计成长点 | 小树一点点长大；**大喊（>90）不算**，只有正常朗读才长 |
| ✨ **自习星空** | 按开始计时，全班越安静星星越亮 | 安静 ⭐ / 有点吵 🌤 / 很吵 ⛈ 三种状态实时切换 |
| 📋 **任务点名** | 写下任务，点学生名字打勾记完成 | 进度条一目了然，还能"随机点名"抽查 |
| 🌲 **班级小树林** | 每个学生一棵树，按音量给全班投喂 | 46 棵树此消彼长，谁的树大看得见 |

**共用一份学生名单** —— 在「设置 → 学生名单」里改一次，三个模块同步生效。

---

## 🚀 快速开始

### 只想看看效果
直接打开 <https://chenyikai.netlify.app/> 即可，**不需要登录也能用**（数据存在本机浏览器里）。

### 自己部署一份

**方式 A：拖拽（最快，2 分钟）**
1. 登录 <https://app.netlify.com/drop>
2. 把项目文件夹拖进网页

**方式 B：Git 仓库（推荐，自动部署）**
1. 推送到 GitHub
2. Netlify → **Add new site** → **Import an existing project**
3. 选仓库 → Build command 留空 → Publish directory 填 `.`
4. 完成，会得到 `https://xxx.netlify.app`

**方式 C：本地预览**
```bash
python -m http.server 8000
# 浏览器打开 http://127.0.0.1:8000
```

### 接上云端（可选）
想要多台电脑共享数据、换电脑接着用，就把 Supabase 接上 —— 详细步骤见 **[部署指南](部署指南.md)**。

---

## 🎤 可选：本地音频桥接（把延迟压到最低）

浏览器采集麦克风，即使优化到极限也有 10ms 延迟。这个项目附带一个**原生采集程序**：

```
麦克风 → PortAudio(10ms 缓冲) → 本地算 dB → WebSocket(本机) → 网页只画图
```

| | 浏览器麦克风 | 本地桥接 |
|---|---|---|
| 延迟 | ~10ms | **10ms（本机实测）** |
| 环境底噪校准 | ❌ | ✅ |
| 麦克风掉线自动恢复 | ❌ | ✅ |

**教室里怎么装**（Win10 企业版 LTSC 也能用，**不需要装 Python**）：
1. 去 [Releases](https://github.com/) 下载 `早读桥接.exe`
2. 整个文件夹拷到教室电脑
3. 双击 `早读桥接.exe` → 选"是"（开机自动运行）
4. 托盘出现绿色麦克风图标，右键可打开设置 / 重新校准 / 退出

详见 [`bridge/README.md`](bridge/README.md)。

---

## 📖 文档

| 文档 | 内容 |
|---|---|
| 📘 [`使用教程.md`](使用教程.md) | **老师日常怎么用** —— 四个模块玩法、投影建议、故障排查 |
| 🚀 [`部署指南.md`](部署指南.md) | **怎么部署上线** —— Supabase 建表、Netlify 发布、常见问题 |
| 🖥️ [`教室电脑使用说明.md`](教室电脑使用说明.md) | 教室机三步操作卡 |
| 🔧 [`bridge/README.md`](bridge/README.md) | 本地音频桥接技术细节 |
| 📦 [`supabase/schema.sql`](supabase/schema.sql) | 云端建表脚本（5 张表 + 行级安全策略） |

---

## 🛠 技术栈

```
纯前端静态站点（无框架、无构建步骤）
├── HTML + CSS + 原生 JS
├── Supabase        → 数据库 / 登录 / 行级安全策略
├── Netlify         → 静态托管 + 自动部署
└── Python + PortAudio → 可选的本地低延迟音频桥接
```

**没有构建步骤** —— 改完代码刷新页面就是最新的，不需要 npm install。

---

## 🔐 关于密钥

`supabase-config.js` 里放的是 Supabase 的 **Publishable key**（`sb_publishable_` 开头），
这个 key 设计上就是给前端用的，配合数据库的**行级安全策略（RLS）**保证安全 —— 别人拿到也读不到你的班级数据。

> ⚠️ **绝对不能**把 **secret key**（`sb_secret_` 开头）填进这个文件，那是服务端专用密钥，
> 放进前端等于把数据库大门敞开。代码里有自动检测，填错了会直接报错提示。

想换成自己的 Supabase 项目：复制 `supabase-config.example.js` 的内容改掉即可。

---

## 📁 目录结构

```
.
├── index.html              # 主页面（所有模块）
├── css/style.css           # 样式
├── js/
│   ├── app.js              # 核心逻辑（四个模块 + 画布绘制）
│   ├── cloud.js            # Supabase 封装（登录 / 同步）
│   └── bridge.js           # 本地音频桥接客户端（WebSocket）
├── supabase/
│   └── schema.sql          # 云端建表脚本
├── bridge/                 # 本地音频桥接（Python）
│   ├── bridge.py           # 主程序
│   ├── winui.py            # Win32 托盘图标 + 控制面板
│   ├── *.bat               # 一键启动 / 开机自启 / 状态检查
│   └── build_exe.py        # 打包成免安装 exe
├── docs/images/            # README 用的截图
├── releases/               # 打包好的 exe（已 gitignore，走 GitHub Releases）
├── 使用教程.md              # 老师使用手册
├── 部署指南.md              # 部署上线手册
├── 教室电脑使用说明.md       # 教室机操作卡
└── netlify.toml            # Netlify 部署配置
```

---

## 📄 License

MIT © 2026 陈奕铠
