# -*- coding: utf-8 -*-
"""ASIN 看板三服务守护（跨平台 · 路径自适应）

守护端口：
  8787 周度监控入口  (node server.js)
  8788 关键词趋势    (python dashboard/server.py)
  8790 利润测算      (python profit/server.py)

可选：守护 SIF 浏览器（CDP 9222）。设置环境变量 ASIN_BROWSER_CMD 即可，
值为浏览器启动命令（整条命令），守护进程发现 9222 不通时会按该命令拉起。

每 20 秒检测一次，挂了自动拉起。所有路径基于本文件所在目录推导。

用法：
  python guard_services.py

环境变量：
  ASIN_NODE          node.exe 完整路径（默认自动查找）
  ASIN_BROWSER_CMD   浏览器启动命令，例如：
                     linux:   chromium --headless=new --no-sandbox --remote-debugging-port=9222 --user-data-dir=/opt/asin/profile https://www.sif.com
                     windows: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --headless=new --remote-debugging-port=9222 --user-data-dir=C:\\asin-profile https://www.sif.com
"""
import os
import shlex
import shutil
import socket
import subprocess
import sys
import time
from datetime import datetime

BASE = os.path.dirname(os.path.abspath(__file__))
LOG = os.path.join(BASE, "guard.log")
IS_WIN = os.name == "nt"

# Windows 隐藏控制台窗口；Linux 用新会话脱离父进程
POPEN_OPTS = {"creationflags": 0x08000000} if IS_WIN else {"start_new_session": True}

PY = sys.executable

NODE = os.environ.get("ASIN_NODE") or shutil.which("node") or ""
if not NODE:
    for cand in (
        r"C:\Program Files\nodejs\node.exe",
        r"C:\Program Files (x86)\nodejs\node.exe",
        r"D:\Program Files\node\node.exe",
        "/usr/bin/node",
        "/usr/local/bin/node",
    ):
        if os.path.isfile(cand):
            NODE = cand
            break

CDP_PORT = int(os.environ.get("SIF_CDP_PORT", "9222"))
BROWSER_CMD = os.environ.get("ASIN_BROWSER_CMD", "").strip()

SVCS = [
    {"port": 8787, "exe": NODE, "args": ["server.js"],
     "cwd": BASE, "name": "8787-entry"},
    {"port": 8788, "exe": PY, "args": ["-u", "server.py"],
     "cwd": os.path.join(BASE, "dashboard"), "name": "8788-keyword"},
    {"port": 8790, "exe": PY, "args": ["-u", "server.py"],
     "cwd": os.path.join(BASE, "profit"), "name": "8790-profit"},
]


def port_open(port, host="127.0.0.1"):
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.settimeout(1.5)
    try:
        return s.connect_ex((host, port)) == 0
    finally:
        s.close()


def log(msg):
    try:
        with open(LOG, "a", encoding="utf-8") as f:
            f.write("%s  %s\n" % (datetime.now().strftime("%Y-%m-%d %H:%M:%S"), msg))
    except Exception:
        pass


def spawn(cmd, cwd, shell=False):
    return subprocess.Popen(
        cmd, cwd=cwd, shell=shell,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        **POPEN_OPTS
    )


def main():
    log("guard started (pid=%d, base=%s, os=%s)" % (os.getpid(), BASE, os.name))
    log("python=%s" % PY)
    log("node=%s" % (NODE or "NOT FOUND"))
    if not NODE:
        log("WARN node 未找到，8787 无法自动拉起（装 Node.js 18+ 或设 ASIN_NODE）")
    log("browser guard=%s" % ("ON" if BROWSER_CMD else "OFF"))

    while True:
        for s in SVCS:
            if port_open(s["port"]):
                continue
            if not s["exe"]:
                log("SKIP %s: 可执行文件未配置" % s["name"])
                continue
            if not os.path.isdir(s["cwd"]):
                log("SKIP %s: 目录不存在 %s" % (s["name"], s["cwd"]))
                continue
            try:
                spawn([s["exe"]] + s["args"], s["cwd"])
                log("restarted %s" % s["name"])
            except Exception as e:
                log("FAILED %s: %r" % (s["name"], e))

        # SIF 浏览器：仅在配置了启动命令时守护
        if BROWSER_CMD and not port_open(CDP_PORT):
            try:
                if IS_WIN:
                    spawn(BROWSER_CMD, BASE, shell=True)
                else:
                    spawn(shlex.split(BROWSER_CMD), BASE, shell=False)
                log("restarted sif-browser (cdp %d)" % CDP_PORT)
            except Exception as e:
                log("FAILED sif-browser: %r" % (e,))

        time.sleep(20)


if __name__ == "__main__":
    main()
