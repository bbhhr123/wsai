#!/usr/bin/env bash
# wsai 每日备份：SQLite 在线备份 + WhatsApp 登录态 + 知识库，保留 7 天
# 安装：crontab -e 加入  15 3 * * * /opt/wsai/scripts/backup.sh >> /opt/wsai/logs/backup.log 2>&1
set -euo pipefail
DATA=/opt/wsai/data
B="$DATA/backups"
mkdir -p "$B"
STAMP=$(date +%Y%m%d-%H%M%S)

python3 - "$DATA/wsai.db" "$B/wsai-$STAMP.db" <<'PY'
import sqlite3, sys
src, dst = sys.argv[1], sys.argv[2]
s = sqlite3.connect(src)
d = sqlite3.connect(dst)
s.backup(d)
d.close(); s.close()
PY

tar czf "$B/auth-$STAMP.tar.gz" -C "$DATA" auth
find "$B" -type f -mtime +7 -delete
echo "[$(date '+%F %T')] backup ok: $STAMP"