#!/usr/bin/env bash
# Проверка безопасности сервера — ТОЛЬКО ЧТЕНИЕ, ничего не меняет.
# Запуск на сервере:  sudo bash security-check.sh > report.txt 2>&1   — и прислать report.txt.
# Пароли, токены и ключи в отчёт НЕ попадают: про файлы с секретами пишутся только права доступа.
set -u
h() { printf '\n===== %s =====\n' "$1"; }

h 'Система'
uname -sr; . /etc/os-release 2>/dev/null && echo "$PRETTY_NAME"; uptime

h 'Обновления безопасности (ожидают установки)'
if command -v apt >/dev/null; then apt list --upgradable 2>/dev/null | grep -ci security | sed 's/^/пакетов с исправлениями безопасности: /'; fi
[ -f /etc/apt/apt.conf.d/20auto-upgrades ] && cat /etc/apt/apt.conf.d/20auto-upgrades || echo 'автообновления: не настроены'
[ -f /var/run/reboot-required ] && echo 'НУЖНА ПЕРЕЗАГРУЗКА (обновлено ядро)'

h 'SSH (вход на сервер)'
sshd -T 2>/dev/null | grep -Ei '^(port|permitrootlogin|passwordauthentication|pubkeyauthentication|kbdinteractiveauthentication|maxauthtries|x11forwarding|allowusers) '
echo "ключей в authorized_keys у root: $(grep -cv '^\s*#' /root/.ssh/authorized_keys 2>/dev/null || echo 0)"

h 'Попытки взлома SSH за сутки'
(journalctl -u ssh -u sshd --since '24 hours ago' 2>/dev/null || cat /var/log/auth.log 2>/dev/null) | grep -ci 'failed password\|invalid user' | sed 's/^/неудачных входов: /'
command -v fail2ban-client >/dev/null && fail2ban-client status 2>/dev/null | head -5 || echo 'fail2ban: не установлен'

h 'Фаервол'
command -v ufw >/dev/null && ufw status verbose 2>/dev/null | head -25 || echo 'ufw: не установлен'
command -v nft >/dev/null && nft list ruleset 2>/dev/null | grep -c 'drop\|reject' | sed 's/^/правил drop\/reject в nftables: /'

h 'Что слушает снаружи (порты на всех адресах)'
ss -tulpnH 2>/dev/null | awk '$5 !~ /^(127\.|\[::1\]|::1)/ {print $1, $5, $7}' | sort -u

h 'Docker: контейнеры и проброшенные порты'
if command -v docker >/dev/null; then
  docker ps --format '{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}'
  echo; echo 'Контейнеры с правами root-хоста (privileged / docker.sock / host-сеть):'
  for c in $(docker ps -q); do
    docker inspect -f '{{.Name}} privileged={{.HostConfig.Privileged}} network={{.HostConfig.NetworkMode}} mounts={{range .Mounts}}{{.Source}} {{end}}' "$c" \
      | grep -E 'privileged=true|network=host|docker.sock' || true
  done
  echo; echo 'Контейнеры, где процесс работает от root:'
  for c in $(docker ps -q); do u=$(docker inspect -f '{{.Config.User}}' "$c"); [ -z "$u" ] || [ "$u" = root ] || [ "$u" = 0 ] && docker inspect -f '{{.Name}}' "$c"; done
fi

h 'Процессы ботов вне Docker (node/python) и от кого запущены'
ps -eo user,pid,etime,cmd --sort=user | grep -E 'node|python|php|java|go-' | grep -v grep | cut -c1-160

h 'Файлы с секретами: кто может их читать (содержимое не выводится)'
find / -xdev \( -name '.env' -o -name '*.env' -o -name 'config*.json' -o -name '*secret*' -o -name '*.pem' -o -name '*token*' \) \
  -not -path '*/node_modules/*' -not -path '/proc/*' -not -path '/usr/*' -not -path '/snap/*' 2>/dev/null \
  | head -60 | while read -r f; do stat -c '%A %U:%G %n' "$f"; done
echo; echo 'Секреты, доступные на чтение всем (должно быть пусто):'
find / -xdev \( -name '.env' -o -name '*.env' -o -name '*.pem' \) -perm -o+r -not -path '*/node_modules/*' -not -path '/proc/*' 2>/dev/null | head -20

h 'Git-репозитории ботов: не лежат ли секреты в истории (только имена файлов)'
for d in $(find /opt /srv /home /root -maxdepth 3 -name .git -type d 2>/dev/null); do
  r=$(dirname "$d"); n=$(git -C "$r" log --all --name-only --format= 2>/dev/null | grep -cE '(^|/)\.env$|\.pem$|secret|token')
  echo "$r: файлов-секретов в истории git: $n"
done

h 'Готово'
echo 'Пришлите этот вывод — разберу и скажу, что поправить.'
