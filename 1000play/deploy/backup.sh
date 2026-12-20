#!/usr/bin/env bash
# Ежедневная копия базы (горячая, без остановки игры); хранится 14 дней.
set -euo pipefail
DATA=/var/lib/1000play
sqlite3 "$DATA/1000play.sqlite" ".backup '$DATA/backups/1000play-$(date +%F).sqlite'"
find "$DATA/backups" -name '1000play-*.sqlite' -mtime +14 -delete
