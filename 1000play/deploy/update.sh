#!/usr/bin/env bash
# Автообновление: подтягивает ветку с GitHub и перезапускает игру, если есть изменения.
# Перед перезапуском прогоняет тесты — сломанный коммит на сервер не попадёт.
set -euo pipefail
SRC=/opt/1000play
APP=$SRC/1000play
BRANCH=$(cat /etc/1000play.branch)
cd "$SRC"
git fetch -q origin "$BRANCH"
[ "$(git rev-parse HEAD)" = "$(git rev-parse FETCH_HEAD)" ] && exit 0
PREV=$(git rev-parse HEAD)
OLD_LOCK=$(sha1sum "$APP/package-lock.json" | cut -d' ' -f1)
git checkout -q -B "$BRANCH" FETCH_HEAD
cd "$APP"
[ "$(sha1sum package-lock.json | cut -d' ' -f1)" != "$OLD_LOCK" ] && npm ci --omit=dev --no-audit --no-fund
if ! DATA_DIR=$(mktemp -d) npm test >/tmp/1000play-test.log 2>&1; then
  echo "Тесты не прошли — откат на $PREV" >&2
  cd "$SRC" && git checkout -q -B "$BRANCH" "$PREV"
  (cd "$APP" && npm ci --omit=dev --no-audit --no-fund)
  exit 1
fi
install -m 644 deploy/systemd/*.service deploy/systemd/*.timer /etc/systemd/system/
systemctl daemon-reload
systemctl restart 1000play.service
echo "Обновлено: $PREV → $(git -C "$SRC" rev-parse --short HEAD)"
