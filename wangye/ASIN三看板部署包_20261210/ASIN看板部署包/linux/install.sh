#!/usr/bin/env bash
# ASIN 三看板 · Linux 安装脚本
# 用法：sudo bash linux/install.sh
set -euo pipefail

echo "== 1/4 安装系统依赖 =="
if command -v apt-get >/dev/null 2>&1; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq nodejs npm python3 python3-pip python3-venv \
      chromium chromium-driver xvfb curl fonts-wqy-zenhei fonts-wqy-microhei
elif command -v yum >/dev/null 2>&1; then
  yum install -y nodejs python3 python3-pip chromium xvfb curl
else
  echo "[错误] 未识别的包管理器，请手动安装: nodejs(18+) python3 chromium xvfb curl"
  exit 1
fi

echo "== 2/4 校验版本 =="
node -v || { echo "[错误] node 未安装"; exit 1; }
python3 -V
NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "[错误] Node 版本过低（当前 $NODE_MAJOR），需要 18+。建议用 NodeSource 升级："
  echo "  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y nodejs"
  exit 1
fi

echo "== 3/4 检查 Chromium =="
CHROME_BIN=$(command -v chromium || command -v chromium-browser || command -v google-chrome || true)
if [ -z "$CHROME_BIN" ]; then
  echo "[错误] 未找到 chromium，请手动安装"
  exit 1
fi
echo "chromium: $CHROME_BIN"

echo "== 4/4 安装 Python 依赖（仅 8790 图片功能需要 playwright）=="
pip3 install --quiet --upgrade pip
pip3 install --quiet playwright || echo "[警告] playwright 安装失败，8790 的产品图功能将不可用（其余功能正常）"
python3 -m playwright install chromium 2>/dev/null || echo "[提示] playwright chromium 未安装，可跳过"

echo ""
echo "安装完成。下一步："
echo "  1) 首次登录 SIF:  bash linux/start.sh   （后台起浏览器）"
echo "  2) 生成登录二维码: python3 linux/sif-login.py"
echo "  3) 浏览器访问 http://<本机IP>:8788/login-qr.png 扫码"
echo "  4) 部署为服务:     sudo cp linux/asin-dashboard.service /etc/systemd/system/ && sudo systemctl enable --now asin-dashboard"
