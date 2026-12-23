// Telegram: проверка подписи Mini App (initData), привязка аккаунта, простой бот с кнопкой «Играть».
// Токен бота берётся только из окружения (TELEGRAM_BOT_TOKEN) и никуда не пишется.
import crypto from 'node:crypto';

const MAX_AGE_SEC = 24 * 3600;

/**
 * Проверка initData по документации Telegram:
 * secret = HMAC_SHA256(key="WebAppData", bot_token); hash = HMAC_SHA256(secret, data_check_string).
 * Возвращает { id, first_name, username, … } или null.
 */
export function verifyInitData(initData, botToken, now = Date.now()) {
  if (!botToken || typeof initData !== 'string' || initData.length > 4096) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash || !/^[0-9a-f]{64}$/.test(hash)) return null;
  params.delete('hash');
  const dataCheck = [...params.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const expected = crypto.createHmac('sha256', secret).update(dataCheck).digest();
  if (!crypto.timingSafeEqual(expected, Buffer.from(hash, 'hex'))) return null;
  const authDate = Number(params.get('auth_date'));
  if (!authDate || now / 1000 - authDate > MAX_AGE_SEC) return null;
  try {
    const user = JSON.parse(params.get('user') || 'null');
    return user && Number.isInteger(user.id) ? user : null;
  } catch {
    return null;
  }
}

/** Подписать initData (для тестов). */
export function signInitData(fields, botToken) {
  const params = new URLSearchParams(fields);
  const dataCheck = [...params.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  params.set('hash', crypto.createHmac('sha256', secret).update(dataCheck).digest('hex'));
  return params.toString();
}

/** Личное сообщение от бота. Работает, если человек хоть раз открывал бота (нажимал «Старт» или «Играть»). */
export async function sendTelegram(token, chatId, text) {
  if (!token) throw new Error('Бот не настроен');
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chatId, text }),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) throw new Error(data.description || 'Telegram не ответил');
}

/**
 * Бот: при старте ставит кнопку меню «Играть» (открывает игру на весь экран)
 * и отвечает на /start кнопкой запуска. Работает длинным опросом, без вебхуков.
 */
export function startBot({ token, url, log = console }) {
  if (!token || !url) return null;
  const api = async (method, body) => {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(`${method}: ${data.description}`);
    return data.result;
  };
  const webApp = { text: 'Играть', web_app: { url } };
  let offset = 0;
  let stopped = false;

  async function setup() {
    await api('setChatMenuButton', { menu_button: { type: 'web_app', ...webApp } });
    await api('setMyCommands', { commands: [{ command: 'start', description: 'Открыть игру' }] });
    await api('setMyDescription', { description: 'Тысяча Благого — семейная карточная игра: выкладки, мост, джокеры, кантраме. Нажмите «Играть» — игра откроется на весь экран, вход запомнится.' });
    await api('setMyShortDescription', { short_description: 'Карточная игра «Тысяча Благого» для своих. play1000.ru' });
  }

  async function poll() {
    while (!stopped) {
      try {
        const updates = await api('getUpdates', { offset, timeout: 50, allowed_updates: ['message'] });
        for (const u of updates) {
          offset = u.update_id + 1;
          const msg = u.message;
          if (msg?.text?.startsWith('/start')) {
            await api('sendMessage', {
              chat_id: msg.chat.id,
              text: 'Тысяча Благого\nНажмите «Играть» — игра откроется на весь экран. Войдите один раз, дальше вход будет автоматическим.',
              reply_markup: { inline_keyboard: [[webApp]] },
            });
          }
        }
      } catch (e) {
        log.warn('[telegram]', e.message);
        await new Promise(r => setTimeout(r, 5000));
      }
    }
  }

  setup().catch(e => log.warn('[telegram] настройка:', e.message));
  poll();
  return { stop: () => { stopped = true; } };
}
