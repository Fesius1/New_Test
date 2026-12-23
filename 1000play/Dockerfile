# Игровой сервер «Тысячи Благого».
ARG NODE_IMAGE=node:22-bookworm-slim

# Этап сборки: компилятор и Python нужны, только если для better-sqlite3 нет готового бинарника под эту версию Node.
FROM ${NODE_IMAGE} AS deps
RUN apt-get update -q && apt-get install -y -q --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

# Итоговый образ — без инструментов сборки.
FROM ${NODE_IMAGE}
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data PORT=3000
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# База стран скачивается при первом запуске (и обновляется при перезапуске раз в месяц).
CMD ["sh", "-c", "find /data/country.mmdb -mtime -30 2>/dev/null | grep -q . || node server/geo-update.js || true; exec node --disable-warning=ExperimentalWarning server/index.js"]
