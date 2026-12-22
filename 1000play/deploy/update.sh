#!/usr/bin/env bash
# Автообновление: если в ветке есть новые коммиты — собрать образ, прогнать тесты, перезапустить игру
# и убедиться, что она поднялась. Не поднялась за 90 секунд — вернуть предыдущую версию.
set -euo pipefail
ROOT=/opt/1000play
SRC=$ROOT/src
BRANCH=$(cat "$ROOT/branch")
COMPOSE=(docker compose -f "$ROOT/compose.yml" --env-file "$ROOT/.compose.env")
cd "$SRC"
git fetch -q origin "$BRANCH"
NEW=$(git rev-parse FETCH_HEAD)
[ "$(git rev-parse HEAD)" = "$NEW" ] && exit 0
# Коммит, который уже не прошёл проверку, повторно не собираем — ждём следующего.
[ -f "$ROOT/failed" ] && [ "$(cat "$ROOT/failed")" = "$NEW" ] && exit 0
PREV=$(git rev-parse HEAD)

fail() {
  echo "$NEW" > "$ROOT/failed"
  echo "Обновление до ${NEW:0:7} не прошло: $1 — остаётся ${PREV:0:7}" >&2
  git checkout -q -B "$BRANCH" "$PREV"
  exit 1
}

git checkout -q -B "$BRANCH" FETCH_HEAD
docker build -q -t 1000play:candidate "$SRC/1000play" >/dev/null || fail "сборка"
docker run --rm --cpus 1 --memory 768m -e DATA_DIR=/tmp/test 1000play:candidate npm test --silent >/tmp/1000play-test.log 2>&1 || fail "тесты (см. /tmp/1000play-test.log)"

docker tag 1000play:live 1000play:previous 2>/dev/null || true
docker tag 1000play:candidate 1000play:live
cp "$SRC/1000play/deploy/compose.yml" "$SRC/1000play/deploy/Caddyfile" "$ROOT/"
"${COMPOSE[@]}" up -d

# Игра должна стать «healthy» (проверка /healthz внутри контейнера). Ждём до 3 минут: при запуске раз в месяц
# скачивается база стран, а проверка здоровья в первый раз срабатывает только через 30 секунд.
for _ in $(seq 1 36); do
  sleep 5
  [ "$(docker inspect -f '{{.State.Health.Status}}' 1000play-game-1 2>/dev/null)" = healthy ] && break
done
if [ "$(docker inspect -f '{{.State.Health.Status}}' 1000play-game-1 2>/dev/null)" != healthy ]; then
  docker logs --tail 50 1000play-game-1 > /tmp/1000play-failed-start.log 2>&1 || true
  docker tag 1000play:previous 1000play:live
  "${COMPOSE[@]}" up -d
  fail "игра не поднялась за 3 минуты (см. /tmp/1000play-failed-start.log), возвращена предыдущая версия"
fi

# Скрипт обновления обновляет и сам себя.
install -m 755 "$SRC/1000play/deploy/update.sh" /usr/local/bin/1000play-update
docker image prune -f >/dev/null
echo "Обновлено: ${PREV:0:7} → ${NEW:0:7}"
