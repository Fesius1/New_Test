#!/usr/bin/env bash
# Автообновление: если в ветке есть новые коммиты — собрать образ, прогнать тесты, и только тогда перезапустить игру.
# Если тесты не прошли, работает прежняя версия, а код откатывается.
set -euo pipefail
ROOT=/opt/1000play
SRC=$ROOT/src
BRANCH=$(cat "$ROOT/branch")
cd "$SRC"
git fetch -q origin "$BRANCH"
NEW=$(git rev-parse FETCH_HEAD)
[ "$(git rev-parse HEAD)" = "$NEW" ] && exit 0
# Коммит, который уже не прошёл тесты, повторно не собираем — ждём следующего.
[ -f "$ROOT/failed" ] && [ "$(cat "$ROOT/failed")" = "$NEW" ] && exit 0
PREV=$(git rev-parse HEAD)
git checkout -q -B "$BRANCH" FETCH_HEAD
if docker build -q -t 1000play:candidate "$SRC/1000play" >/dev/null &&
   docker run --rm -e DATA_DIR=/tmp/test 1000play:candidate npm test --silent >/tmp/1000play-test.log 2>&1; then
  docker tag 1000play:candidate 1000play:live
  cp "$SRC/1000play/deploy/compose.yml" "$SRC/1000play/deploy/Caddyfile" "$ROOT/"
  docker compose -f "$ROOT/compose.yml" --env-file "$ROOT/.compose.env" up -d
  docker image prune -f >/dev/null
  echo "Обновлено: ${PREV:0:7} → $(git rev-parse --short HEAD)"
else
  echo "$NEW" > "$ROOT/failed"
  echo "Тесты не прошли (см. /tmp/1000play-test.log) — остаётся ${PREV:0:7}" >&2
  git checkout -q -B "$BRANCH" "$PREV"
  exit 1
fi
