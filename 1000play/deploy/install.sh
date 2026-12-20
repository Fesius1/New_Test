#!/usr/bin/env bash
# Установка «Тысячи Благого» на чистый Ubuntu 22.04/24.04 (облачный сервер Рег.облака).
# Запуск от root:  curl -fsSL <raw-ссылка на этот файл> | bash -s -- 1000play.ru
# Повторный запуск безопасен: обновляет код и конфигурацию, данные не трогает.
set -euo pipefail

DOMAIN="${1:?Укажите домен: install.sh 1000play.ru}"
BRANCH="${BRANCH:-claude/beautiful-clarke-tk79r3}"
REPO="${REPO:-https://github.com/Fesius1/New_Test.git}"
SRC=/opt/1000play            # git-клон
APP=$SRC/1000play            # приложение внутри репозитория
DATA=/var/lib/1000play       # база и бэкапы
ENV_FILE=/etc/1000play.env

export DEBIAN_FRONTEND=noninteractive
log() { printf '\n\033[1;33m== %s\033[0m\n' "$*"; }

log "Системные пакеты"
apt-get update -q
apt-get install -y -q curl git ca-certificates gnupg debian-keyring debian-archive-keyring apt-transport-https ufw sqlite3

if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  log "Node.js 22"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y -q nodejs
fi

if ! command -v caddy >/dev/null; then
  log "Caddy (HTTPS-сертификаты автоматически)"
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -q
  apt-get install -y -q caddy
fi

log "Код ($BRANCH)"
id -u play >/dev/null 2>&1 || useradd --system --home-dir "$DATA" --shell /usr/sbin/nologin play
if [ -d "$SRC/.git" ]; then
  git -C "$SRC" fetch -q origin "$BRANCH"
  git -C "$SRC" checkout -q -B "$BRANCH" FETCH_HEAD
else
  git clone -q --branch "$BRANCH" --depth 50 "$REPO" "$SRC"
fi
echo "$BRANCH" > /etc/1000play.branch
(cd "$APP" && npm ci --omit=dev --no-audit --no-fund)

log "Данные и настройки"
install -d -o play -g play -m 750 "$DATA" "$DATA/backups"
if [ ! -f "$ENV_FILE" ]; then
  cat > "$ENV_FILE" <<EOF
NODE_ENV=production
PORT=3000
DATA_DIR=$DATA
ADMIN_LOGINS=Fesius
ADMIN_SETUP_TOKEN=$(openssl rand -hex 16)
EOF
  chmod 600 "$ENV_FILE"
fi
# Публичный адрес (для Telegram Mini App) и токен бота — только в настройках сервера, не в коде.
set_env() { grep -q "^$1=" "$ENV_FILE" && sed -i "s|^$1=.*|$1=$2|" "$ENV_FILE" || echo "$1=$2" >> "$ENV_FILE"; }
set_env PUBLIC_URL "https://$DOMAIN"
if [ -n "${TELEGRAM_BOT_TOKEN:-}" ]; then set_env TELEGRAM_BOT_TOKEN "$TELEGRAM_BOT_TOKEN"; fi
runuser -u play -- env DATA_DIR="$DATA" node "$APP/server/geo-update.js" || echo "База стран не скачалась — повторится по таймеру"

log "Службы"
install -m 644 "$APP/deploy/systemd/"*.service "$APP/deploy/systemd/"*.timer /etc/systemd/system/
install -m 755 "$APP/deploy/update.sh" /usr/local/bin/1000play-update
install -m 755 "$APP/deploy/backup.sh" /usr/local/bin/1000play-backup
sed "s/{{DOMAIN}}/$DOMAIN/g" "$APP/deploy/Caddyfile" > /etc/caddy/Caddyfile
systemctl daemon-reload
systemctl enable --now 1000play.service 1000play-update.timer 1000play-backup.timer 1000play-geo.timer
systemctl restart 1000play.service
systemctl reload caddy || systemctl restart caddy

log "Файрвол"
ufw allow OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null

sleep 2
IP=$(curl -fsS4 https://api.ipify.org || hostname -I | awk '{print $1}')
TOKEN=$(grep ^ADMIN_SETUP_TOKEN= "$ENV_FILE" | cut -d= -f2)
log "Готово"
cat <<EOF
Сервер игры: $(systemctl is-active 1000play)
IP сервера:  $IP

1) В DNS домена $DOMAIN пропишите A-записи:  @ → $IP   и   www → $IP
2) Через 5–30 минут откроется https://$DOMAIN
3) Пароль администратора (один раз):  https://$DOMAIN/godeye?setup=$TOKEN

Обновления с GitHub подтягиваются сами каждые 5 минут (ветка $BRANCH).
Telegram-бот: $(grep -q '^TELEGRAM_BOT_TOKEN=' "$ENV_FILE" && echo 'подключён' || echo 'не подключён (запустите скрипт ещё раз с TELEGRAM_BOT_TOKEN=…)')
EOF
