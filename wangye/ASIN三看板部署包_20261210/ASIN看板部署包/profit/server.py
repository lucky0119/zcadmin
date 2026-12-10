# -*- coding: utf-8 -*-
"""
利润测算看板本地服务
- 静态托管 home.html
- POST /api/fetch-asoas  {"asins": [...]}  ->  {"results": {asin: 0.58}, "failed": {asin: "原因"}}
  通过 Playwright 驱动带登录态的 Chromium 打开 SIF 反查流量词页，自动识别"广告流量"占比
- GET  /api/status        -> 检查 SIF 登录状态
- POST /api/debug-dump    {"asin": "B0XXXX"}  -> 把该页所有 XHR JSON 存到 debug_dump.json（用于调优识别逻辑）

首次使用：服务会弹出浏览器窗口，请在窗口中登录 SIF（登录态会保存在 .sif_profile，仅需一次）。
"""
import json
import re
import pathlib
import threading
import queue
import http.server
import socketserver
import urllib.request
import urllib.parse

from playwright.sync_api import sync_playwright

BASE = pathlib.Path(__file__).parent
HTML = BASE / "home.html"
PROFILE = BASE / ".sif_profile"
DUMP = BASE / "debug_dump.json"
IMG_CACHE = BASE / "img_cache"
IMG_CACHE.mkdir(exist_ok=True)

SIF_CHROME_CDP = "http://127.0.0.1:9222"  # 专用 SIF Chrome 调试端口

PORT = 8790


# ---------------- Playwright 工作线程（所有浏览器操作都在此线程执行） ----------------
class Job:
    def __init__(self, fn, *args):
        self.fn = fn
        self.args = args
        self.event = threading.Event()
        self.result = None


class SifWorker:
    def __init__(self):
        self._q = queue.Queue()
        self._t = threading.Thread(target=self._run, daemon=True)
        self._t.start()

    def submit(self, fn, *args, timeout=180):
        job = Job(fn, *args)
        self._q.put(job)
        if not job.event.wait(timeout):
            raise TimeoutError("SIF 拉取超时")
        if isinstance(job.result, dict) and job.result.get("__error__"):
            raise RuntimeError(job.result["__error__"])
        return job.result

    def _run(self):
        while True:
            job = self._q.get()
            try:
                job.result = job.fn(*job.args)
            except Exception as e:  # noqa
                job.result = {"__error__": str(e)}
            job.event.set()


class SifFetcher:
    def __init__(self):
        self._pw = None
        self._ctx = None
        self._page = None
        self._lock = threading.Lock()

    def _ensure(self):
        # 上下文失效（窗口被手动关闭等）时自动重建
        if self._ctx is not None:
            try:
                _ = self._ctx.pages  # 探活
                try:
                    if self._page is None or self._page.is_closed():
                        self._page = self._ctx.new_page()
                except Exception:  # noqa
                    self._page = self._ctx.new_page()
                return
            except Exception:  # noqa
                self._ctx = None
                self._page = None
        self._pw = sync_playwright().start()
        # 无图形界面的服务器（Linux）必须 headless；Windows 默认有头便于首次登录
        _headless = os.environ.get(
            "SIF_HEADLESS", "1" if os.name != "nt" else "0") == "1"
        _args = ["--disable-blink-features=AutomationControlled", "--lang=zh-CN"]
        if os.name != "nt":
            # root 运行 + 容器/服务器环境必需
            _args += ["--no-sandbox", "--disable-dev-shm-usage"]
        self._ctx = self._pw.chromium.launch_persistent_context(
            str(PROFILE),
            headless=_headless,
            viewport={"width": 1440, "height": 900},
            args=_args,
        )
        self._page = self._ctx.pages[0] if self._ctx.pages else self._ctx.new_page()

    # ---------- 登录检测 ----------
    def check_login(self):
        self._ensure()
        page = self._page
        try:
            # 直接访问反查流量词页：未登录会被重定向回首页/登录页
            page.goto(
                "https://www.sif.com/reverse?country=US&asin=B0CHNL1JYB&piece=latelyDay&date=30",
                wait_until="domcontentloaded", timeout=30000)
            page.wait_for_timeout(4000)
            if "/reverse" not in page.url:
                return {"logged_in": False,
                        "message": "SIF 未登录：请在弹出的 Playwright 浏览器窗口中登录（登录一次即可，之后自动保持）"}
            return {"logged_in": True, "message": "SIF 已登录，可以直接拉取"}
        except Exception as e:  # noqa
            return {"logged_in": False, "message": "检测失败：" + str(e)[:150]}

    # ---------- 抓取单个 ASIN ----------
    def _collect_and_read(self, asin, dump=False):
        page = self._page
        bodies = []

        def on_resp(resp):
            try:
                ct = resp.headers.get("content-type", "")
                if "json" in ct:
                    bodies.append({"url": resp.url, "data": resp.json()})
            except Exception:  # noqa
                pass

        page.on("response", on_resp)
        try:
            url = f"https://www.sif.com/reverse?country=US&asin={asin}&piece=latelyDay&date=30"
            page.goto(url, wait_until="domcontentloaded", timeout=45000)
            page.wait_for_timeout(8000)  # 等待 XHR 与图表渲染
            if dump:
                DUMP.write_text(json.dumps(bodies, ensure_ascii=False, indent=1), encoding="utf-8")
            # 1) 从 XHR JSON 中识别
            val = self._scan_bodies(bodies)
            if val is not None:
                return val, "api"
            # 2) 兜底：页面 HTML 文本中的"广告流量 xx%"
            html = page.content()
            for pat in [r"广告流量[^0-9%]{0,12}([\d.]+)\s*%", r"([\d.]+)\s*%[^0-9]{0,12}广告流量"]:
                m = re.findall(pat, html)
                if m:
                    return float(m[0]) / 100.0, "dom"
            return None, "not_found"
        finally:
            page.remove_listener("response", on_resp)

    def _scan_bodies(self, bodies):
        """在所有 XHR JSON 中递归寻找『广告流量』占比。
        优先命中含 广告/自然 成对文本的 key；其次 ad+ratio/rate/percent 类 key。"""
        cands = []

        def walk(o):
            if isinstance(o, dict):
                ks = list(o.keys())
                for k, v in o.items():
                    kl = str(k)
                    if isinstance(v, (int, float)):
                        klow = kl.lower()
                        hit = False
                        if "广告" in kl:
                            hit = True
                        elif "ad" in klow and any(w in klow for w in ("ratio", "rate", "percent", "proportion", "traffic", "sp")):
                            hit = True
                        if hit and 0 <= float(v) <= 100:
                            cands.append(float(v))
                    else:
                        walk(v)
            elif isinstance(o, list):
                for v in o:
                    walk(v)

        for b in bodies:
            walk(b["data"])
        if not cands:
            return None
        # 归一化：>1 视为百分数
        norm = [c / 100.0 if c > 1 else c for c in cands]
        # 取出现最频繁的值（多个接口口径一致时更稳）
        best, bestn = None, -1
        for v in set(norm):
            n = norm.count(v)
            if n > bestn:
                best, bestn = v, n
        return best

    def fetch_asoas(self, asins):
        with self._lock:
            self._ensure()
            # 先检查登录态，未登录直接报错，避免逐个空跑
            login = self.check_login()
            if not login.get("logged_in"):
                return {"results": {}, "failed": {a: "SIF 未登录，请在弹出的浏览器窗口登录后重试" for a in asins},
                        "logged_in": False}
            results, failed = {}, {}
            for asin in asins:
                try:
                    val, how = self._collect_and_read(asin)
                    if val is None:
                        failed[asin] = "未识别到广告流量占比"
                    else:
                        results[asin] = round(val, 4)
                except Exception as e:  # noqa
                    failed[asin] = str(e)[:200]
            return {"results": results, "failed": failed, "logged_in": True}

    def debug_dump(self, asin):
        with self._lock:
            self._ensure()
            val, how = self._collect_and_read(asin, dump=True)
            return {"value": val, "how": how, "dumped_to": str(DUMP)}

    # ---------- 产品图片：CDP 连专用 SIF Chrome，从反查流量词页提取主图并下载缓存 ----------
    def fetch_image(self, asin):
        cache = IMG_CACHE / f"{asin}.jpg"
        if cache.exists() and cache.stat().st_size > 1000:
            return {"ok": True, "cached": True}
        pw = sync_playwright().start()
        try:
            browser = pw.chromium.connect_over_cdp(SIF_CHROME_CDP, timeout=10000)
            ctx = browser.contexts[0] if browser.contexts else browser.new_context()
            page = ctx.new_page()
            try:
                page.goto(
                    f"https://www.sif.com/reverse?country=US&asin={asin}&piece=latelyDay&date=30",
                    wait_until="domcontentloaded", timeout=30000)
                page.wait_for_timeout(5000)
                src = page.evaluate(
                    """() => {
                        let best = '';
                        let bestArea = 0;
                        for (const img of document.querySelectorAll('img')) {
                            const s = img.currentSrc || img.src || '';
                            if (!/^https?:/.test(s) || !/\\.(jpe?g|png|webp)/i.test(s)) continue;
                            const r = img.getBoundingClientRect();
                            const area = r.width * r.height;
                            if (area > bestArea) { bestArea = area; best = s; }
                        }
                        return best;
                    }""")
                if not src:
                    raise RuntimeError("SIF 页面未找到产品图（可能未登录或无该 ASIN 数据）")
            finally:
                page.close()
        finally:
            pw.stop()
        # 下载图片（走系统代理，urllib 自动读取环境变量）
        req = urllib.request.Request(src, headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            "Referer": "https://www.amazon.com/",
        })
        data = urllib.request.urlopen(req, timeout=20).read()
        if len(data) < 1000:
            raise RuntimeError("图片下载内容异常")
        cache.write_bytes(data)
        return {"ok": True, "url": src, "bytes": len(data)}


worker = SifWorker()
fetcher = SifFetcher()


# ---------------- HTTP 服务 ----------------
class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):  # 安静模式
        pass

    def _send(self, code, body, ctype="application/json; charset=utf-8"):
        raw = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        # iframe 入口页会追加 ?_t=时间戳 绕过缓存，必须先剥离查询字符串再匹配路由
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        if path in ("/", "/home.html"):
            self._send(200, HTML.read_bytes(), "text/html; charset=utf-8")
        elif path == "/api/status":
            try:
                self._send(200, worker.submit(fetcher.check_login, timeout=60))
            except Exception as e:  # noqa
                self._send(200, {"logged_in": False, "message": str(e)[:150]})
        elif path.startswith("/api/product-img"):
            qs = parsed
            asin = (urllib.parse.parse_qs(qs.query).get("asin") or [""])[0].strip().upper()
            if not re.fullmatch(r"B0[A-Z0-9]{8}", asin):
                return self._send(400, {"error": "bad asin"})
            try:
                worker.submit(fetcher.fetch_image, asin, timeout=90)
            except Exception as e:  # noqa
                return self._send(404, {"error": str(e)[:150]})
            cache = IMG_CACHE / f"{asin}.jpg"
            if cache.exists() and cache.stat().st_size > 1000:
                raw = cache.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "image/jpeg")
                self.send_header("Content-Length", str(len(raw)))
                self.send_header("Cache-Control", "max-age=604800")
                self.end_headers()
                self.wfile.write(raw)
            else:
                self._send(404, {"error": "image unavailable"})
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self):
        n = int(self.headers.get("Content-Length", 0))
        try:
            payload = json.loads(self.rfile.read(n).decode("utf-8") or "{}")
        except Exception:  # noqa
            return self._send(400, {"error": "bad json"})
        if self.path == "/api/fetch-asoas":
            asins = [str(a).strip().upper() for a in (payload.get("asins") or []) if a]
            if not asins:
                return self._send(400, {"error": "asins 为空"})
            try:
                return self._send(200, worker.submit(fetcher.fetch_asoas, asins, timeout=60 * len(asins) + 120))
            except Exception as e:  # noqa
                return self._send(500, {"error": str(e)[:300]})
        elif self.path == "/api/debug-dump":
            asin = str(payload.get("asin", "")).strip().upper()
            try:
                return self._send(200, worker.submit(fetcher.debug_dump, asin, timeout=120))
            except Exception as e:  # noqa
                return self._send(500, {"error": str(e)[:300]})
        else:
            return self._send(404, {"error": "not found"})


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


if __name__ == "__main__":
    with Server(("0.0.0.0", PORT), Handler) as httpd:
        print(f"dashboard server on http://0.0.0.0:{PORT}/home.html")
        httpd.serve_forever()
