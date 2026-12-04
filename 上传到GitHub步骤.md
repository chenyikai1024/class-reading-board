# ============================================================
#  上传到 GitHub —— 照着敲命令就行
# ============================================================
#  打开 PowerShell（Win+R 输入 powershell 回车），把下面每段命令
#  一段一段粘进去执行。
# ============================================================

# ---------- 第一步：去 GitHub 建一个空仓库 ----------
#
#  1. 打开 https://github.com/new
#  2. Repository name 填：class-reading-board
#  3. Description  填：班级早读自习激励大屏
#  4. 选 Public（公开）或 Private（私有）都行
#  5. ⚠️ 下面四个勾都【不要】勾：
#       ☑ Add a README file
#       ☑ Add .gitignore
#       ☑ Choose a license
#       ☑ Allow "Edit" for new contributors
#     （因为我们已经准备好了本地仓库，勾了会冲突）
#  6. 点 Create repository


# ---------- 第二步：把代码推上去 ----------
#
#  把下面这行里的「你的用户名」和「仓库名」换成第一步里用的，
#  然后整行复制到 PowerShell 执行：

cd "D:\桌面\班级早读自习大屏-GitHub版"
git remote add origin https://github.com/你的用户名/class-reading-board.git
git push -u origin main

#  如果提示要登录：GitHub 现在只支持浏览器授权，
#  粘贴后会弹出浏览器窗口 → 用你的 GitHub 账号登录 → 授权 → 回到 PowerShell 即可。
#  （如果卡在密码输入框，粘贴 GitHub 账号密码是无效的，
#    需要用 Personal Access Token：GitHub → Settings → Developer settings
#     → Personal access tokens → Generate new token → 勾 repo）


# ---------- 第三步：把 exe 放进 Releases（可选） ----------
#
#  两个 exe 共 46MB，不适合放进 Git 仓库（会让 clone 变慢），
#  正确做法是作为 Release 附件上传：
#
#  1. 打开你的仓库页面 → 右边栏点 "Releases" → "Create a new release"
#  2. Tag 填 v1.0（任意版本号），Title 填 v1.0
#  3. 滚到最下面 "Upload assets"，把这两个文件拖进去：
#        D:\桌面\班级早读自习大屏-GitHub版\releases\早读桥接.exe
#        D:\桌面\班级早读自习大屏-GitHub版\releases\早读桥接-调试.exe
#  4. 勾 "Set as a pre-release"（或正式版，看你）
#  5. 点 Publish release
#
#  这样别人点 Releases 就能下载免安装版，仓库本身保持轻量。


# ---------- 第四步：接上 Netlify 自动部署 ----------
#
#  1. 登录 https://app.netlify.com
#  2. "Add new site" → "Import an existing project" → 选 GitHub → 选你的仓库
#  3. Build command 留空，Publish directory 填 .
#  4. Deploy → 几秒后得到 https://xxx.netlify.app
#  5. 以后每次 git push，Netlify 会自动重新部署，不用再手动传


# ============================================================
#  如果想把仓库改成私有：
#    GitHub 仓库页面 → Settings → General → Danger Zone
#    → Change visibility → Private
#  （注意：改成私有后 Netlify 需要重新授权一次）
# ============================================================


# ============================================================
#  提示：这个文件夹里已经配好了 git 仓库和首次提交，
#  所以第二步只需要加 remote + push 两条命令，不用再 init/add/commit。
# ============================================================
