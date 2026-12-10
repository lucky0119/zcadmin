#!/usr/bin/env bash
# ASIN 三看板 · Linux 启动脚本
# 作用：启动虚拟显示器(Xvfb) + Chromium(CDP 9222) + 守护进程(管三个看板服务)
# 用法：bash linux/start.sh          （前台运行，Ctrl+C 停止）
#      sudo systemctl start asin-dashboard  （作为服务运行）
set -euo pipefail

BASE=$(cd "$(dirname "$0")/.." && pwd)
export DISPLAY="${DISPLAY:-:99}"
export SIF_HEADLESS="${SIF_HEADLESS:-0}"   # 0 = 有头跑在 Xvfb 上，反检测更好

echo "[1/3] 虚拟显示器 $DISPLAY"
if ! pgrep -f "Xvfb ${DISPLAY}" >/dev/null 2>&1; then
  if ! command -v Xvfb >/dev/null 2>&1; then
    echo "[错误] 未安装 Xvfb，请先执行: sudo bash $BASE/linux/install.sh"
    exit 1
  fi
  Xvfb "${DISPLAY}" -screen 0 1600x900x24 >/dev/null 2>&1 &
  sleep 1
  echo "      Xvfb 已启动"
else
  echo "      Xvfb 已在运行"
fi

echo "[2/3] Chromium 调试端口 9222"
CHROME_BIN=$(command -v chromium || command -v chromium-browser || command -v google-chrome || true)
if [ -z "$CHROME_BIN" ]; then
  echo "[警告] 未找到 chromium，SIF 取数将不可用（看板本身仍能访问）"
else
  PROFILE="$BASE/.chromium-profile"
  mkdir -p "$PROFILE"
  export ASIN_BROWSER_CMD="$CHROME_BIN --no-sandbox --disable-dev-shm-usage --remote-debugging-port=9222 --user-data-dir=$PROFILE --no-first-run --no-default-browser-check --window-size=1600,900 https://www.sif.com"
  echo "      $CHROME_BIN"
fi

echo "[3/3] 启动守护进程（8787 / 8788 / 8790）"
cd "$BASE"
exec python3 "$BASE/guard_services.py"
