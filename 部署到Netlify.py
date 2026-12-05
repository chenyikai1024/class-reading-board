# -*- coding: utf-8 -*-
"""
一键部署到 Netlify —— 改完代码后跑这个就行。

用法：
    python 部署到Netlify.py

前提：Netlify 已登录（或用本文件里的凭据）。
站点：chenyikai.netlify.app  （site id 7059eb10-5e4f-4e6b-a85f-73d20d6673b0）

★ 如果 Netlify 已经和 GitHub 仓库连上，那就不用这个脚本，
  直接 git push 就会自动部署。
"""
import os, io, json, zipfile, urllib.request, urllib.error, sys, time

SITE = "7059eb10-5e4f-4e6b-a85f-73d20d6673b0"
TOKEN = os.environ.get("NETLIFY_AUTH_TOKEN", "").strip()
SRC = os.path.dirname(os.path.abspath(__file__))
SKIP_DIR = {".git", "releases", "__pycache__", "build", "dist", "shots"}
SKIP_FILE = {"bridge.log", ".bridge.lock", "autostart_asked.flag"}


def get_token():
    if TOKEN:
        return TOKEN
    # 从环境变量或常见的本地配置里找
    for p in (os.path.join(SRC, ".netlify-token"),):
        if os.path.exists(p):
            t = open(p, encoding="utf-8").read().strip()
            if t:
                return t
    return ""


def api(path, method="GET", data=None, ctype=None):
    hd = {"User-Agent": "x"}
    tok = get_token()
    if tok:
        hd["Authorization"] = "Bearer " + tok
    if data is not None:
        if ctype:
            hd["Content-Type"] = ctype
        else:
            hd["Content-Type"] = "application/json"
            data = json.dumps(data).encode()
    req = urllib.request.Request("https://api.netlify.com/api/v1" + path,
                                 data=data, method=method, headers=hd)
    try:
        r = urllib.request.urlopen(req, timeout=600)
        raw = r.read()
        return r.status, (json.loads(raw) if raw and raw[:1] in (b"{", b"[") else raw)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")[:400]


def main():
    tok = get_token()
    if not tok:
        print("没有 Netlify 令牌。")
        print("  办法一：设置环境变量  set NETLIFY_AUTH_TOKEN=你的令牌")
        print("  办法二：Netlify → Settings → API tokens → Personal access token")
        print("          然后在同目录建一个 .netlify-token 文件，把令牌贴进去")
        sys.exit(1)

    files = []
    for root, dirs, names in os.walk(SRC):
        dirs[:] = [d for d in dirs if d not in SKIP_DIR]
        for n in names:
            if n in SKIP_FILE or n.endswith((".pyc", ".log")):
                continue
            p = os.path.join(root, n)
            files.append((p, os.path.relpath(p, SRC).replace("\\", "/")))

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for p, rel in files:
            z.write(p, rel)
    zb = buf.getvalue()
    print("打包 %d 个文件 (%.2f MB)" % (len(files), len(zb) / 1048576))

    s, d = api("/sites/%s/deploys" % SITE, "POST", zb, "application/zip")
    if s not in (200, 201):
        print("部署失败:", s, d)
        sys.exit(1)
    did = d.get("id")
    print("已提交部署:", did)

    for i in range(40):
        time.sleep(4)
        _, st = api("/sites/%s/deploys/%s" % (SITE, did))
        state = st.get("state") if isinstance(st, dict) else "?"
        print("  [%d] %s" % (i + 1, state))
        if state in ("ready", "error", "failed"):
            break
    print("\n线上地址: https://chenyikai.netlify.app/")


if __name__ == "__main__":
    main()
