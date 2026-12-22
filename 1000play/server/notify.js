// Уведомления в Telegram: «ваш ход», «зовут за стол», «партия отложена», день рождения.
// Только тем, у кого привязан Telegram и не выключены уведомления; не чаще раза в N минут на одно событие.
import { users } from './db.js';
import { sendTelegram } from './telegram.js';
import { config } from './config.js';

const last = new Map(); // `${userId}:${key}` → время последней отправки
export const siteUrl = () => config.publicUrl || 'https://play1000.ru';
export const roomLink = roomId => `${siteUrl()}/?room=${roomId}`;

export function notifyTg(userId, key, text, gapMin = 15) {
  if (!config.telegramToken || process.env.NODE_ENV === 'test') return false;
  const tg = users.telegramOf(userId);
  const u = tg && users.byId(userId);
  if (!u || users.settings(u).notifyTg === false) return false;
  const k = `${userId}:${key}`;
  if (Date.now() - (last.get(k) || 0) < gapMin * 60_000) return false;
  last.set(k, Date.now());
  if (last.size > 5000) last.clear();
  sendTelegram(config.telegramToken, tg, text).catch(() => {});
  return true;
}
/** Можно ли достучаться до человека через Telegram (для подсказок в интерфейсе). */
export const canNotify = userId => !!users.telegramOf(userId);
