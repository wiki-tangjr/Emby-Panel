# 生产部署产物

本目录把站点上线所需的边界固定下来：Next 只监听回环地址，Caddy 负责公网 HTTPS，运行时数据库、配置、可恢复凭据密钥和备份放在 release checkout 外部。`emby-panel.env.example` 不含可用密钥，不能直接作为生产配置。

## 首次准备

在服务器上创建运行用户和数据目录：

```bash
sudo useradd --system --home /srv/emby-panel --shell /usr/sbin/nologin emby-panel
sudo install -d -o emby-panel -g emby-panel -m 0750 \
  /srv/emby-panel/current /var/lib/emby-panel/data /var/lib/emby-panel/config
sudo install -d -o emby-panel -g emby-panel -m 0700 /var/lib/emby-panel/config/backups
sudo install -d -o root -g emby-panel -m 0750 /etc/emby-panel
sudo install -o root -g emby-panel -m 0640 deploy/emby-panel.env.example \
  /etc/emby-panel/emby-panel.env
sudoedit /etc/emby-panel/emby-panel.env
sudo chmod 0600 /etc/emby-panel/emby-panel.env
```

为 `JWT_SECRET` 和 `CREDENTIAL_ENCRYPTION_KEY` 分别生成独立随机值。部署前必须准备真实域名、DNS、SMTP、上游授权和可恢复的数据库/密钥备份；本地回归中的上游熔断标记不能带到生产。

如果暂时没有 DNS，可以先准备**本机回环 staging**。它会复制已通过数据库门禁的候选库，自动生成仅供本机使用的 JWT/凭据密钥，并把 `PANEL_DOMAIN`、上游、Telegram、SMTP 留空；此 profile 不提供公网访问，也不能替代正式生产预检：

```bash
RUNTIME_DIR="/tmp/emby-panel-local-$(date +%s)"
PATH=/path/to/node/bin:$PATH node scripts/prepare-local-production.mjs \
  --runtime-dir "$RUNTIME_DIR" \
  --database-source /absolute/path/to/repaired-release-candidate.db \
  --port 5511
set -a; . "$RUNTIME_DIR/env"; set +a
python3 scripts/production-environment-preflight.py \
  --repo "$PWD" \
  --env-file "$RUNTIME_DIR/env" \
  --profile local
```

`--profile local` 只允许空域名且要求 `PANEL_PUBLIC_ACCESS=false`；正式 profile 仍会拒绝空域名、示例域名和回环地址。外部集成留空时，相关页面会显示“尚未配置”并安全返回配置提示，账号、套餐、订单、代理商等本地功能仍可使用。

macOS 没有 root 权限时，可把 `--persistent` 运行目录放在用户目录，例如 `~/Library/Application Support/emby-panel`；这会保留数据库、配置和备份，但仍只监听回环地址。正式 Linux 主机仍应使用 `/var/lib/emby-panel`、`/etc/emby-panel/emby-panel.env` 和 systemd 服务。

## 构建和数据库发布

每次发布使用新的不可变 checkout，不在正在服务的目录中原地构建：

```bash
cd /srv/emby-panel/releases/2026-10-06
npm ci
npx prisma generate
NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 npm run build
python3 scripts/release-deployment-audit.py \
  --repo "$PWD" \
  --candidate "$PWD"/.next \
  --output /var/lib/emby-panel/release-audit
python3 scripts/production-environment-preflight.py \
  --repo "$PWD" \
  --env-file /etc/emby-panel/emby-panel.env \
  --domain "$PANEL_DOMAIN"
```

环境预检会拒绝示例密钥、缺失或过短的生产密钥、`dev.db`、发布目录内数据库、占位域名、非私有配置目录、SQLite 完整性错误和外键错误；它只读数据库，不会自动修复或提升任何副本。

数据库发布必须先在一次性副本上完成在线备份、`scripts/release-db-preflight.py`、迁移和恢复演练。源开发库中若仍有孤儿外键记录，先按仓库 README 的归档工具处理，不能在生产库直接删除记录或盲目执行 `prisma migrate resolve`。通过门禁后再把运行时数据库放到 `DATABASE_URL` 指定位置，并执行：

```bash
sudo -u emby-panel env \
  DATABASE_URL=file:/var/lib/emby-panel/data/panel.db \
  /srv/emby-panel/current/node_modules/.bin/prisma migrate deploy
```

`DATABASE_URL`、`PANEL_CONFIG_DIR` 和 `PANEL_PROJECT_ROOT` 必须指向同一发布语义下的路径。升级前保留数据库、`config/.credential-vault-key`（或对应环境密钥）和最近备份；密钥丢失会使历史 `plainPassword` 密文不可恢复。

## 启动和 HTTPS

切换 `current` 符号链接后安装服务单元：

```bash
sudo ln -sfn /srv/emby-panel/releases/2026-10-06 /srv/emby-panel/current
sudo install -o root -g root -m 0644 deploy/emby-panel.service \
  /etc/systemd/system/emby-panel.service
sudo systemctl daemon-reload
sudo systemctl enable --now emby-panel
curl --fail --silent --show-error http://127.0.0.1:5001/api/healthz
```

安装独立的生产备份与健康检查定时器。备份脚本使用 SQLite 在线备份接口，先做完整性检查，再写入带 SHA-256 元数据的快照；它不复制正在写入的数据库文件，也不会访问上游。健康检查失败会以非零状态结束并写入 journald，便于主机监控或日志告警接管：

```bash
sudo install -o root -g root -m 0644 deploy/emby-panel-backup.service \
  deploy/emby-panel-backup.timer \
  deploy/emby-panel-healthcheck.service \
  deploy/emby-panel-healthcheck.timer \
  deploy/emby-panel-health-alert@.service \
  /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now emby-panel-backup.timer emby-panel-healthcheck.timer
sudo systemctl start emby-panel-backup.service
sudo systemctl status emby-panel-backup.timer emby-panel-healthcheck.timer
sudo journalctl -u emby-panel-backup.service -u emby-panel-healthcheck.service --since '1 hour ago'
```

备份定时器每 15 分钟检查 `PANEL_CONFIG_DIR/backup.json` 的 `enabled`、`intervalHours` 和 `maxBackups`，只有到期时才生成快照；定时器停机期间错过的执行由 `Persistent=true` 补跑。备份目录、元数据和审计日志都在 `/var/lib/emby-panel/config/backups`，权限为运行用户专有。发布门禁可离线执行：

```bash
python3 scripts/release-production-controls-audit.py \
  --repo "$PWD" \
  --output /var/lib/emby-panel/release-controls-audit
```

把 `Caddyfile.example` 安装为 Caddy 配置，并在 Caddy 服务环境中设置 `PANEL_DOMAIN=你的正式域名`：

```bash
sudo install -o root -g root -m 0644 deploy/Caddyfile.example /etc/caddy/Caddyfile
sudo systemctl reload caddy
curl --fail --silent --show-error https://你的正式域名/api/healthz
```

Caddy 的站点地址必须是真实域名，不能使用示例域名或裸 IP；这样 Caddy 才会自动申请 HTTPS，应用收到的 `X-Forwarded-Proto: https` 会使登录 Cookie 带上 `Secure` 属性。不要把 Next 端口直接暴露到公网安全组。

## 回滚和运行维护

回滚只切换 `current` 到上一个已经通过构建、数据库和浏览器验收的 release，再重启服务；不要回滚到未包含当前数据库迁移的旧代码。数据库回滚按备份恢复流程执行，并先生成恢复前保护点：

```bash
sudo ln -sfn /srv/emby-panel/releases/previous /srv/emby-panel/current
sudo systemctl restart emby-panel
curl --fail --silent --show-error http://127.0.0.1:5001/api/healthz
```

生产监控至少检查 `/api/healthz`、systemd 重启次数、Caddy 证书续期、磁盘空间、备份审计和 `/var/log/journal` 中的脱敏错误。详细上游、数据库、备份和客户镜像检查只通过登录后的后台健康页执行，不把上游凭据、客户密码或完整数据库路径写进公网响应。

登录与自助注册的限流由数据库持久化，不依赖单进程内存：生产后台的安全设置应开启 `enable_login_attempt_limit`（建议密码错误 5 次、锁定 30 分钟）和 `enable_ip_register_limit`（建议每个 IP 每小时最多 3 次注册）。登录接口同时按账户和 IP 的密码喷洒维度返回 429，注册接口按 IP 返回 429；Caddy 模板另外限制单请求体为 100 MB。通用公网请求频控应在云 WAF/防火墙层配置，或在明确安装了兼容 `rate_limit` 插件的 Caddy 环境中单独加入，不能把未安装插件的指令直接写进标准 Caddy 配置。
