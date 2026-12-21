#!/usr/bin/env bash
# Установка «Тысячи Благого» в Docker (отдельный проект /opt/1000play, другие контейнеры сервера не трогаются).
#   curl -fsSL https://raw.githubusercontent.com/Fesius1/New_Test/claude/beautiful-clarke-tk79r3/1000play/deploy/install.sh | bash -s -- play1000.ru
# Необязательно: TELEGRAM_BOT_TOKEN=… перед bash — токен бота уйдёт только в /opt/1000play/.env.
# Повторный запуск безопасен: обновляет код и настройки, данные игроков не трогает.
set -euo pipefail

DOMAIN="${1:?Укажите домен: install.sh play1000.ru}"
BRANCH="${BRANCH:-claude/beautiful-clarke-tk79r3}"
REPO="${REPO:-https://github.com/Fesius1/New_Test.git}"
ROOT=/opt/1000play
SRC=$ROOT/src
ENV_FILE=$ROOT/.env
log() { printf '\n\033[1;33m== %s\033[0m\n' "$*"; }

command -v docker >/dev/null || { log "Docker"; curl -fsSL https://get.docker.com | sh; }
command -v git >/dev/null || { apt-get update -q && apt-get install -y -q git; }

log "Код ($BRANCH)"
mkdir -p "$ROOT"
if [ -d "$SRC/.git" ]; then
  git -C "$SRC" fetch -q origin "$BRANCH"
  git -C "$SRC" checkout -q -B "$BRANCH" FETCH_HEAD
else
  git clone -q --branch "$BRANCH" --depth 50 "$REPO" "$SRC"
fi
echo "$BRANCH" > "$ROOT/branch"
cp "$SRC/1000play/deploy/compose.yml" "$SRC/1000play/deploy/Caddyfile" "$ROOT/"

log "Настройки"
if [ ! -f "$ENV_FILE" ]; then
  printf 'ADMIN_LOGINS=Fesius\nADMIN_SETUP_TOKEN=%s\n' "$(openssl rand -hex 16)" > "$ENV_FILE"
  chmod 600 "$ENV_FILE"
fi
set_env() { grep -q "^$1=" "$ENV_FILE" && sed -i "s|^$1=.*|$1=$2|" "$ENV_FILE" || echo "$1=$2" >> "$ENV_FILE"; }
set_env PUBLIC_URL "https://$DOMAIN"
if [ -n "${TELEGRAM_BOT_TOKEN:-}" ]; then set_env TELEGRAM_BOT_TOKEN "$TELEGRAM_BOT_TOKEN"; fi
echo "DOMAIN=$DOMAIN" > "$ROOT/.compose.env"

log "Сборка и проверка"
docker build -q -t 1000play:candidate "$SRC/1000play" >/dev/null
docker run --rm -e DATA_DIR=/tmp/test 1000play:candidate npm test --silent >/dev/null
docker tag 1000play:candidate 1000play:live
docker compose -f "$ROOT/compose.yml" --env-file "$ROOT/.compose.env" up -d

log "Автообновление, копии базы, мониторинг"
install -m 755 "$SRC/1000play/deploy/update.sh" /usr/local/bin/1000play-update
cat > /etc/systemd/system/1000play-update.service <<'EOF'
[Unit]
Description=Тысяча Благого — обновление с GitHub (с тестами и откатом)
[Service]
Type=oneshot
ExecStart=/usr/local/bin/1000play-update
EOF
cat > /etc/systemd/system/1000play-update.timer <<'EOF'
[Unit]
Description=Тысяча Благого — проверка обновлений каждые 5 минут
[Timer]
OnBootSec=3min
OnUnitActiveSec=5min
[Install]
WantedBy=timers.target
EOF
cat > /etc/systemd/system/1000play-backup.service <<'EOF'
[Unit]
Description=Тысяча Благого — ежедневная копия базы
[Service]
Type=oneshot
ExecStart=/usr/bin/docker compose -f /opt/1000play/compose.yml --env-file /opt/1000play/.compose.env exec -T game node tools/backup.js
EOF
cat > /etc/systemd/system/1000play-backup.timer <<'EOF'
[Unit]
Description=Тысяча Благого — копия базы в 04:30
[Timer]
OnCalendar=*-*-* 04:30
Persistent=true
[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
systemctl enable --now 1000play-update.timer 1000play-backup.timer >/dev/null

# Проверка доступности сайта существующим мониторингом сервера (если он есть).
ALERTS=/etc/altpostman-alerts.json
if command -v python3 >/dev/null; then
  python3 - "$ALERTS" "$DOMAIN" <<'PY'
import json, os, sys
path, domain = sys.argv[1], sys.argv[2]
data = json.load(open(path)) if os.path.exists(path) else {}
data.setdefault("sites", {})["1000play"] = f"https://{domain}"
json.dump(data, open(path, "w"), ensure_ascii=False, indent=2)
PY
fi

if command -v ufw >/dev/null && ufw status | grep -q active; then
  ufw allow 80/tcp >/dev/null
  ufw allow 443/tcp >/dev/null
fi

sleep 3
IP=$(curl -fsS4 https://api.ipify.org || hostname -I | awk '{print $1}')
TOKEN=$(grep ^ADMIN_SETUP_TOKEN= "$ENV_FILE" | cut -d= -f2)
log "Готово"
cat <<EOF
Игра: $(docker inspect -f '{{.State.Status}}' 1000play-game-1 2>/dev/null || echo '?')
IP сервера: $IP

1) DNS домена $DOMAIN: A-записи  @ → $IP  и  www → $IP
2) Когда DNS обновится, Caddy сам получит сертификат: https://$DOMAIN
3) Пароль администратора Fesius (один раз): https://$DOMAIN/godeye?setup=$TOKEN
Telegram-бот: $(grep -q '^TELEGRAM_BOT_TOKEN=' "$ENV_FILE" && echo 'подключён' || echo 'не подключён (повторите установку с TELEGRAM_BOT_TOKEN=…)')
Обновления из ветки $BRANCH подтягиваются каждые 5 минут, только если проходят тесты.
EOF
