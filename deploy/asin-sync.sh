#!/usr/bin/env bash
# =============================================================================
# 把 ASIN 三看板同步到内网服务器并重启服务
# 在开发机执行：bash deploy/asin-sync.sh
#
# 目标：root@192.168.99.61:/opt/asin-board
# 服务：asin-8787（入口/周度） / asin-8788（关键词趋势） / asin-8790（利润测算）
# 安全：venv/ 不参与同步；dashboard_data.json、img_cache、product_images 按源覆盖
#       （如需保留线上数据，先把对应文件从服务器拷回本地再同步）
# =============================================================================
set -Eeuo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
ROOT="$(pwd)"
TARGET="${ASIN_TARGET:-root@192.168.99.61}"
DEST="${ASIN_DEST:-/opt/asin-board}"
SSH_OPTS="-o StrictHostKeyChecking=no -o ConnectTimeout=10"

# 源目录：优先无日期的 ASIN看板部署包，否则自动匹配 ASIN三看板部署包_* 中最新带部署包的那个
SRC="$ROOT/wangye/ASIN看板部署包"
if [[ ! -d "$SRC" ]]; then
  SRC="$(find "$ROOT/wangye" -maxdepth 2 -type d -path '*/ASIN看板部署包' -printf '%T@ %p\n' 2>/dev/null | sort -rn | head -1 | cut -d' ' -f2-)"
fi
if [[ -z "$SRC" || ! -d "$SRC" ]]; then
  echo "源目录不存在：请确认 wangye/ 下有 ASIN看板部署包 目录" >&2
  exit 1
fi

echo "[+] 源目录 : $SRC"
echo "[+] 目标   : $TARGET:$DEST"

rsync -az --delete \
  --exclude 'venv/' \
  --exclude '.sif-chrome-profile/' \
  --exclude '.chromium-profile/' \
  --exclude 'scripts/' \
  --exclude 'service.log' \
  --exclude 'guard.log' \
  --exclude '__pycache__/' \
  --exclude '*.pyc' \
  -e "ssh $SSH_OPTS" \
  "$SRC/" "$TARGET:$DEST/"

echo "[+] 修复属主并重启三个服务"
ssh $SSH_OPTS "$TARGET" 'bash -s' <<REMOTE
set -e
chown -R www:www $DEST
chmod 0755 $DEST
systemctl restart asin-8787 asin-8788 asin-8790
sleep 3
for s in asin-8787 asin-8788 asin-8790; do
  printf '%s: ' "\$s"
  systemctl is-active "\$s"
done
for u in 8787/home.html 8788/index.html 8790/home.html; do
  curl -s -o /dev/null -w "%{http_code} \$u\n" "http://127.0.0.1:\$u"
done
REMOTE

echo "[+] 完成，内网入口：http://192.168.99.61:8787/home.html"
