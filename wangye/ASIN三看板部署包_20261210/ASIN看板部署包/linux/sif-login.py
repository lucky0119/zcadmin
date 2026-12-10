# -*- coding: utf-8 -*-
"""SIF 登录辅助（Linux / 无图形界面用）

原理：连接已在跑的 Chromium（CDP 9222），打开 sif.com 登录框，
把二维码截图存到 dashboard/login-qr.png，再用手机扫码完成登录。
登录成功后 token 写入浏览器 profile，之后重启也不用再登。

用法：
  1. bash linux/start.sh        # 另开一个终端，先让浏览器和看板跑起来
  2. python3 linux/sif-login.py # 生成二维码
  3. 浏览器打开 http://<服务器IP>:8788/login-qr.png
  4. 微信扫码，脚本会自动检测到登录成功

参数：
  --password   使用手机号+密码登录（会提示输入，不回显）
  --wait N     等待登录的秒数，默认 300
"""
import argparse
import getpass
import os
import sys
import time

try:
    from playwright.sync_api import sync_playwright
except ImportError:
    print("[错误] 未安装 playwright：pip3 install playwright && python3 -m playwright install chromium")
    sys.exit(1)

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(BASE, "dashboard", "login-qr.png")
CDP = os.environ.get("SIF_CDP_URL", "http://127.0.0.1:9222")
SIF = "https://www.sif.com"


def grab(page, path):
    """优先截纯二维码（.qr-code img），其次二维码容器/弹窗，最后整页。
    只截二维码能避免整页截图把二维码缩得很小，手机更易扫。"""
    # 1) 纯二维码图片：单独放大截图，得到接近正方形的大图
    for selector in (".qr-code img", ".qrcode img", ".qr-code canvas", "[class*=qr-code] img"):
        try:
            el = page.locator(selector).first
            el.wait_for(state="visible", timeout=5000)
            box = el.bounding_box()
            if not box or box["width"] < 80:
                continue
            # 放大 3 倍截图（device_scale_factor 提升清晰度），再补白边便于识别
            el.screenshot(path=path, scale="css")
            _pad_and_upscale(path, pad_ratio=0.08)
            return True
        except Exception:
            continue
    # 2) 二维码容器或登录弹窗
    for selector in (".qr-code", ".el-dialog"):
        try:
            el = page.locator(selector).first
            el.wait_for(state="visible", timeout=5000)
            el.screenshot(path=path, scale="css")
            _pad_and_upscale(path, pad_ratio=0.06)
            return True
        except Exception:
            continue
    # 3) 兜底整页
    try:
        page.screenshot(path=path, full_page=False)
        return True
    except Exception as e:
        print("[警告] 截图失败:", e)
        return False


def _pad_and_upscale(path, pad_ratio=0.08):
    """给二维码补白边并放大，提升手机扫码识别率。PIL 不可用时跳过。"""
    try:
        from PIL import Image
        im = Image.open(path).convert("RGB")
        w, h = im.size
        pad = int(max(w, h) * pad_ratio) + 8
        canvas = Image.new("RGB", (w + pad * 2, h + pad * 2), "white")
        canvas.paste(im, (pad, pad))
        # 放大到约 560px 宽，前端显示更清晰
        target = 560
        if canvas.width < target:
            scale = target / canvas.width
            canvas = canvas.resize((target, int(canvas.height * scale)), Image.LANCZOS)
        canvas.save(path, "PNG")
    except ImportError:
        pass
    except Exception as e:
        print("[警告] 二维码美化跳过:", str(e)[:80])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--password", action="store_true", help="用手机号+密码登录")
    ap.add_argument("--wait", type=int, default=300, help="等待登录秒数")
    args = ap.parse_args()

    with sync_playwright() as p:
        try:
            browser = p.chromium.connect_over_cdp(CDP)
        except Exception as e:
            print(f"[错误] 连不上浏览器 {CDP}：{e}")
            print("       请先运行 bash linux/start.sh")
            sys.exit(2)

        ctx = browser.contexts[0] if browser.contexts else browser.new_context()
        page = ctx.pages[0] if ctx.pages else ctx.new_page()

        # 已登录则直接退出
        page.goto(SIF, wait_until="domcontentloaded", timeout=45000)
        page.wait_for_timeout(2500)
        tok = page.evaluate("localStorage.getItem('token')||''")
        if tok:
            print("已经是登录状态，无需重复登录（token 长度 %d）" % len(tok))
            sys.exit(0)

        # 打开登录框
        try:
            page.get_by_text("登录", exact=True).first.click(timeout=8000)
            page.wait_for_timeout(2500)
        except Exception:
            print("[提示] 未找到登录按钮，尝试直接截图当前页面")

        if args.password:
            phone = input("SIF 手机号: ").strip()
            pwd = getpass.getpass("SIF 密码（不回显）: ")
            try:
                page.get_by_text("手机号密码登录", exact=True).first.click(timeout=5000)
                page.wait_for_timeout(1200)
                page.locator("input[type=text]").first.fill(phone)
                page.locator("input[type=password]").first.fill(pwd)
                page.get_by_text("登录", exact=True).last.click(timeout=5000)
                page.wait_for_timeout(4000)
                print("已提交账号密码，等待服务端响应…")
            except Exception as e:
                print("[警告] 自动填表失败，请改用扫码：", str(e)[:120])
        else:
            ok = grab(page, OUT)
            print("")
            print("=" * 58)
            if ok:
                print("二维码已生成：", OUT)
                print("请在浏览器打开： http://<服务器IP>:8788/login-qr.png")
                print("（页面每 10 秒刷新可看到最新二维码）")
            else:
                print("截图失败，请手动检查浏览器状态")
            print("=" * 58)
            print("")

        # 轮询登录结果
        deadline = time.time() + args.wait
        print("等待扫码登录（最多 %d 秒）…" % args.wait)
        while time.time() < deadline:
            try:
                tok = page.evaluate("localStorage.getItem('token')||''")
            except Exception:
                tok = ""
            if tok:
                print("")
                print("[成功] SIF 登录完成（token 长度 %d）" % len(tok))
                print("       登录态已写入浏览器 profile，重启后依然有效。")
                print("       现在可以测试取数：点击看板上的「SIF 拉取」按钮。")
                try:
                    os.remove(OUT)
                except OSError:
                    pass
                sys.exit(0)
            time.sleep(3)

        print("")
        print("[超时] 未检测到登录。可能原因：")
        print("  - 二维码已过期：重新运行本脚本生成新的")
        print("  - 手机未完成确认：微信扫码后需在手机上点确认")
        print("  - 页面被风控拦截：SIF 可能提示「异常登录」，请在手机上按提示处理")
        sys.exit(3)


if __name__ == "__main__":
    main()
