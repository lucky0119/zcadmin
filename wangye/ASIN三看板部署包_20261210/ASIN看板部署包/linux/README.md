# Linux 服务器部署指南

> 适用于：Ubuntu / Debian / CentOS 等无图形界面的 Linux 服务器。
> 目标：三个看板常驻运行，SIF 取数正常，**不需要 start.bat、不需要人工开浏览器窗口**。

---

## 一、为什么不能直接拷 Windows 的 Chrome 登录态

| 项 | 说明 |
|---|---|
| Cookie 加密 | Windows 用 DPAPI 加密，Linux 解不开，拷过去是废的 |
| 凭据形式 | SIF 的登录态在 `localStorage.token`（JWT），**纯 HTTP 调用会被拒（code=-7）** |
| 被拒原因 | SIF 前端在 URL 上加了签名参数 `_m=Sif_xxx`，缺了就不放行 |

所以正确做法不是"复制 token"，而是**在服务器上跑一个真浏览器，让 SIF 自己的 JS 生成签名**。本套件就是干这个的。

---

## 二、安装（一次性）

```bash
# 1. 把整个部署包传到服务器，例如 /opt/asin-board
sudo mkdir -p /opt/asin-board
sudo tar -xzf ASIN三看板部署包_*.zip -C /tmp
sudo cp -r /tmp/ASIN看板部署包/* /opt/asin-board/

# 2. 装依赖
cd /opt/asin-board
sudo bash linux/install.sh
```

`install.sh` 会装：Node.js(18+)、Python3、Chromium、Xvfb、中文字体、playwright。

> Node 版本过低时，脚本会提示用 NodeSource 升级到 22.x。

---

## 三、首次登录 SIF（只做一次）

```bash
# 终端 A：启动浏览器 + 三个服务（前台，保持不关）
cd /opt/asin-board
bash linux/start.sh

# 终端 B：生成登录二维码
cd /opt/asin-board
python3 linux/sif-login.py
```

然后用**任意一台能访问服务器的电脑**打开：

```
http://<服务器IP>:8788/login-qr.png
```

手机微信扫码 → 手机上点确认 → 终端 B 会打印 `[成功] SIF 登录完成`。

登录态存在 `/opt/asin-board/.chromium-profile`，**重启机器也不用再登**。

> 如果扫码二维码显示不出来，检查 8788 是否已放行（`sudo ufw allow 8788` 或 firewalld 对应命令）。
>
> 不支持扫码时可用账号密码：`python3 linux/sif-login.py --password`

---

## 四、部署为开机自启服务

```bash
# 按实际路径改 service 文件里的 WorkingDirectory / User
sudo cp /opt/asin-board/linux/asin-dashboard.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now asin-dashboard

# 查看状态与日志
systemctl status asin-dashboard
tail -f /opt/asin-board/service.log
tail -f /opt/asin-board/guard.log
```

放行端口：

```bash
# ufw
sudo ufw allow 8787/tcp && sudo ufw allow 8788/tcp && sudo ufw allow 8790/tcp
# firewalld
sudo firewall-cmd --permanent --add-port=8787/tcp --add-port=8788/tcp --add-port=8790/tcp && sudo firewall-cmd --reload
```

访问入口：`http://<服务器IP>:8787/home.html`

---

## 五、守护机制说明

`linux/start.sh` → `guard_services.py` 统一管理：

| 对象 | 检测 | 挂了怎么办 |
|---|---|---|
| 8787 Node | 每 20s 探 TCP | 自动重启 |
| 8788 Python | 每 20s 探 TCP | 自动重启 |
| 8790 Python | 每 20s 探 TCP | 自动重启 |
| Chromium 9222 | 每 20s 探端口 | 按 `ASIN_BROWSER_CMD` 重新拉起 |

日志：`guard.log`（自动重启记录）。

---

## 六、已知限制（务必先看）

1. **单账号单会话**：SIF 一个账号同时只能有一个活跃会话。服务器登录后，你在自己电脑上再登 SIF，会把服务器踢下线（反之亦然）。建议服务器用专用账号，或本机不再登 SIF。

2. **异常登录检测**：SIF 有风控，短时间多地登录会弹「账号异常登录提醒」并强制登出。服务器固定 IP 常驻一般没问题，但**不要频繁重启登录**。

3. **token 会过期**：JWT 有效期约 5 天，到期后取数会报「登录态已失效」。届时**重新跑一次 `sif-login.py` 扫码**即可，不需要重启服务。

4. **8790 的产品图功能**：它用独立的 `.sif_profile`（playwright 自己启动浏览器），需要额外登录一次。如果不需要产品图，可以忽略，页面会显示「离线」占位，其他功能正常。要启用就再次运行：
   ```bash
   cd /opt/asin-board/profit && python3 server.py
   # 然后点看板里的「检测登录」，按提示完成
   ```

5. **不要在离线环境硬编码 token**：本套件不含任何明文凭据，登录态只在浏览器 profile 里，profile 目录权限建议 700。

---

## 七、常见问题

**Q：`http://ip:8787/home.html` 打不开**
先 `curl -I http://127.0.0.1:8787/home.html`。本机通、外部不通 → 防火墙/安全组。

**Q：看板能开，点「SIF 拉取」报「未登录」**
`curl -s http://127.0.0.1:9222/json/version` 看浏览器是否活着；再跑 `python3 linux/sif-login.py` 确认登录态。

**Q：Chromium 起不来**
看 `ps aux | grep chromium`。常见原因：没装 `--no-sandbox`（root 必须）、磁盘满、`.chromium-profile` 权限不对。

**Q：想换端口**
8787 支持 `PORT` 环境变量；8788/8790 改各自 `server.py` 顶部 `PORT`，同时改 `guard_services.py` 的 `SVCS` 和防火墙。
