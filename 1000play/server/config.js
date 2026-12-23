import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const config = {
  root,
  port: Number(process.env.PORT || 3000),
  dataDir: process.env.DATA_DIR || path.join(root, 'data'),
  // Логины администраторов (панель God Eye), через запятую.
  adminLogins: (process.env.ADMIN_LOGINS || 'Fesius').split(',').map(s => s.trim().toLowerCase()).filter(Boolean),
  // Одноразовый токен для первой установки пароля администратора через /godeye?setup=…
  adminSetupToken: process.env.ADMIN_SETUP_TOKEN || '',
  // Куки только по HTTPS (в продакшене за nginx с TLS).
  secureCookies: process.env.NODE_ENV === 'production',
  geoDb: process.env.GEO_DB || path.join(process.env.DATA_DIR || path.join(root, 'data'), 'country.mmdb'),
  botDelayMs: Number(process.env.BOT_DELAY_MS || 900),
  // Каким прокси доверять (для настоящего IP игрока): loopback — Caddy на том же хосте, uniquelocal — в Docker-сети.
  trustProxy: process.env.TRUST_PROXY || 'loopback',
  // Telegram Mini App: токен бота и публичный адрес игры (https://play1000.ru).
  telegramToken: process.env.TELEGRAM_BOT_TOKEN || '',
  telegramBotName: process.env.TELEGRAM_BOT_NAME || 'play_1000_fesius_bot',
  publicUrl: process.env.PUBLIC_URL || '',
};

export const isAdminLogin = login => config.adminLogins.includes(String(login).toLowerCase());
