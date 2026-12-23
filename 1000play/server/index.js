import crypto from 'node:crypto';
// HTTP + WebSocket сервер «Тысячи Благого».
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import { Server } from 'socket.io';
import { config } from './config.js';
import * as auth from './auth.js';
import { users, stats, unlocks } from './db.js';
import { initGeo, countryOf, regionUnlock } from './geo.js';
import { ACHIEVEMENTS, checkPassive, moscow } from './achievements.js';
import { createRooms } from './rooms.js';
import { updateMedals, medalBoard, myMedals, notices } from './medals.js';
import { applyQueenAvatars, applyCustomAvatars } from './special.js';
import { learnInfo } from './bot/learn.js';
import { flairOf, cleanShowcase, cleanSubtitle, cleanWreath, forgetFlair, WREATHS, applyTitleGrants, specialTitlesOf } from './flair.js';
import { calendar, claim, records } from './daily.js';
import * as C from './compete.js';
import { chipsOf, reactionsOf, addChips } from './watch.js';
import { friendIds } from './friends.js';
import { notifyTg, siteUrl } from './notify.js';
import * as S from './social.js';
import * as SOLO from './solo.js';
import * as K from './collect.js';
import { myGames as gameHistory, replayFor, headToHead, yearSummary, chartsOf, museum } from './history.js';
import { gallery, chooseAvatar, savePhoto, avatarOf, AvatarError, AVATAR_DIR } from './avatars.js';
import { BOT_LEVELS } from './bot/index.js';
import { verifyInitData, startBot, sendTelegram } from './telegram.js';

await initGeo();

const PUBLIC = path.join(config.root, 'public');
const BACKS = JSON.parse(fs.readFileSync(path.join(PUBLIC, 'backs', 'backs.json'), 'utf8'));
const TABLES = JSON.parse(fs.readFileSync(path.join(PUBLIC, 'tables', 'tables.json'), 'utf8'));
const BADGES = new Set(fs.readdirSync(path.join(PUBLIC, 'badges')).map(f => f.replace(/\.webp$/, '')));
// Вероятность каждого достижения по симуляции 40 000 партий (tools/ach-report.js → server/ach-odds.json).
const ODDS = fs.existsSync(path.join(config.root, 'server', 'ach-odds.json')) ? JSON.parse(fs.readFileSync(path.join(config.root, 'server', 'ach-odds.json'), 'utf8')).odds : {};
// Нарисованные медали и нашивки званий (если уже импортированы): какие файлы есть.
const listArt = dir => (fs.existsSync(path.join(PUBLIC, dir)) ? fs.readdirSync(path.join(PUBLIC, dir)).map(f => f.replace(/\.webp$/, '')) : []);
const ART = { medals: listArt('medals'), ranks: listArt('ranks'), mascots: listArt('mascots'), postcards: listArt('postcards'), events: listArt('events'), bots: listArt('bots'), goldTicket: fs.existsSync(path.join(PUBLIC, 'backs', 'gold-ticket.webp')) };
const HINT_GAMES = 10;
const SECRET = new Set(ACHIEVEMENTS.filter(a => a.secret).map(a => a.id));
const DEFAULT_SETTINGS = { deck: 'mine', back: 'mine', table: 'felt-green', sound: true, soundPack: 'classic', effect: 'confetti' };
const SOUND_PACKS = ['classic', 'casino', 'retro'];
// Анимации побед: часть открывается достижениями (как в public/js/effects.js).
const EFFECT_LOCK = { confetti: null, fireworks: 'wins_10', gold: 'kantrame_10', off: null };
const DECKS = fs.readdirSync(path.join(PUBLIC, 'decks')).filter(d => fs.existsSync(path.join(PUBLIC, 'decks', d, 'deck.json')));

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', config.trustProxy);
// JSON: обычные запросы до 20 КБ, загрузка фото-аватарки (base64) — до 100 КБ.
const jsonSmall = express.json({ limit: '20kb' }), jsonPhoto = express.json({ limit: '100kb' });
app.use((req, res, next) => (req.path === '/api/avatar/photo' ? jsonPhoto : jsonSmall)(req, res, next));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // Браузер запоминает: этот сайт — только по HTTPS (год), подменить на http по дороге нельзя.
  if (req.secure || req.get('x-forwarded-proto') === 'https') res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  res.setHeader('Referrer-Policy', 'same-origin');
  // Встраивание разрешено только веб-версиям Telegram (Mini App открывается там во фрейме).
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' https://telegram.org; img-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:; frame-ancestors 'self' https://web.telegram.org https://webk.telegram.org https://webz.telegram.org");
  next();
});

// Общий модуль правил отдаётся браузеру как есть.
// Кеширование: код и страницы браузер перепроверяет при каждом заходе (если не менялись — быстрый ответ 304),
// поэтому обновления видны сразу; тяжёлые картинки кешируются на сутки.
const cacheHeaders = (res, file) => {
  res.setHeader('Cache-Control', /\.(webp|png|jpg|svg|woff2)$/.test(file) ? 'public, max-age=86400' : 'no-cache');
};
app.use('/shared', express.static(path.join(config.root, 'shared'), { setHeaders: cacheHeaders }));
app.use(express.static(PUBLIC, { extensions: ['html'], setHeaders: cacheHeaders }));
// Фото-аватарки игроков (имя файла — id и расширение; версия в ?v= сбрасывает кеш при замене).
app.use('/avatars/u', express.static(AVATAR_DIR, { setHeaders: res => res.setHeader('Cache-Control', 'public, max-age=86400') }));
app.get('/godeye', (req, res) => res.sendFile(path.join(PUBLIC, 'godeye.html')));
app.get('/healthz', (req, res) => res.json({ ok: true }));

// Сессия: httpOnly-кука, а внутри Telegram (где куки во фрейме могут не работать) — заголовок Authorization.
const tokenOf = req => {
  const h = req.headers.authorization;
  if (h?.startsWith('Bearer ')) return h.slice(7);
  return auth.parseCookies(req.headers.cookie)[auth.COOKIE];
};
const currentUser = req => auth.userFromToken(tokenOf(req));
const api = fn => async (req, res) => {
  try { res.json({ ok: true, ...(await fn(req, res)) }); }
  catch (e) {
    if (e instanceof auth.AuthError && /^\/api\/(login|register|admin-setup)$/.test(req.path)) auth.noteFailure(req.ip);
    if (!(e instanceof auth.AuthError)) console.error(e);
    res.status(e instanceof auth.AuthError ? 400 : 500).json({ ok: false, error: e instanceof auth.AuthError ? e.message : 'Ошибка сервера' });
  }
};
const needUser = req => currentUser(req) || (() => { throw new auth.AuthError('Нужно войти'); })();

/** Визит: регион по IP открывает региональную рубашку, день визита идёт в пассивные достижения. */
function touchRegion(user, ip) {
  checkPassive(user, { visits: stats.markVisit(user.id, moscow().day) });
  const country = countryOf(ip);
  if (!country) return null;
  if (user.country !== country) users.setCountry(user.id, country);
  const item = regionUnlock(country);
  return unlocks.add(user.id, item) ? item : null;
}

function profile(user) {
  const own = unlocks.list(user.id).map(u => u.item);
  const has = new Set(own);
  const opened = item => item.group === 'base' || (!item.achievement && !item.region && !item.mascot) ||
    (item.achievement && has.has('ach:' + item.achievement)) || (item.region && has.has('region:' + item.region)) ||
    (item.mascot && has.has('mascotback:' + item.mascot));
  const backs = BACKS.map(b => {
    const unlocked = opened(b);
    // Секретные рубашки не выдают название секретного достижения, пока оно не получено.
    return { ...b, unlocked, ...(b.group === 'secret' && !unlocked ? { name: '???' } : {}) };
  });
  const tables = TABLES.map(t => ({ ...t, unlocked: opened(t) }));
  return {
    user: { id: user.id, login: user.login, admin: auth.isAdmin(user), creator: auth.isAdmin(user), avatarId: user.avatar?.startsWith('g:') ? user.avatar.slice(2) : null, country: user.country, telegram: users.hasTelegram(user.id) },
    medals: myMedals(user.id),
    calendar: calendar(user.id),
    chips: chipsOf(user.id),
    album: K.albumOf(user.id),
    event: K.eventToday(),
    reactions: reactionsOf(user.id),
    art: ART,
    avatars: gallery(user.id),
    avatar: avatarOf(user),
    flair: flairOf(user.id), wreathNames: WREATHS, specialTitles: specialTitlesOf(user.id),
    // Подсказка «лучшие комбинации» — только для новичков (первые 10 партий); создателю — всегда.
    hints: auth.isAdmin(user) || (Number(stats.get(user.id)?.games) || 0) < HINT_GAMES,
    notices: notices.unseen(user.id),
    settings: (st => (inSeason(st.deck) ? st : { ...st, deck: DEFAULT_SETTINGS.deck }))({ ...DEFAULT_SETTINGS, ...users.settings(user) }),
    stats: stats.get(user.id),
    achievements: ACHIEVEMENTS.map(a => ({ ...a, unlocked: has.has('ach:' + a.id), badge: BADGES.has(a.id), odds: ODDS[a.id] || null })),
    backs,
    tables,
    botLevels: BOT_LEVELS,
    // Сезонные колоды показываются только в свой сезон.
    decks: DECK_INFO.filter(d => inSeason(d.id)),
  };
}

const DECK_INFO = DECKS.map(id => ({ id, ...JSON.parse(fs.readFileSync(path.join(PUBLIC, 'decks', id, 'deck.json'), 'utf8')) }));
const mskMonth = () => new Date(Date.now() + 3 * 3600e3).getUTCMonth() + 1;
/** Колода доступна сейчас: не сезонная или сейчас её сезон (по Москве). */
function inSeason(deckId) {
  const d = DECK_INFO.find(x => x.id === deckId);
  return !Array.isArray(d?.season) || d.season.includes(mskMonth());
}

function setSession(res, token) { res.setHeader('Set-Cookie', auth.sessionCookie(token)); }

/** Если запрос пришёл из Telegram Mini App с действительной подписью — привязать аккаунт и вернуть токен. */
function telegramLink(req, user, token) {
  const tg = verifyInitData(req.body?.initData, config.telegramToken);
  if (!tg) return {};
  users.linkTelegram(tg.id, user.id);
  return { token };
}

app.post('/api/register', api(async (req, res) => {
  auth.rateLimit(req.ip);
  const { user, token } = await auth.register(req.body?.login, req.body?.password);
  // Пришёл по ссылке на стол — хозяин стола становится тем, кто пригласил (для семейного древа).
  if (req.body?.ref) { try { S.setInviter(user.id, String(req.body.ref)); } catch { /* неверная ссылка — не важно */ } }
  setSession(res, token);
  touchRegion(user, req.ip);
  return { ...profile(users.byId(user.id)), ...telegramLink(req, user, token) };
}));

app.post('/api/login', api(async (req, res) => {
  auth.rateLimit(req.ip);
  const { user, token } = await auth.login(req.body?.login, req.body?.password);
  setSession(res, token);
  touchRegion(user, req.ip);
  return { ...profile(users.byId(user.id)), ...telegramLink(req, user, token) };
}));

app.post('/api/admin-setup', api(async (req, res) => {
  auth.rateLimit(req.ip);
  const { user, token } = await auth.adminSetup(req.body?.token, req.body?.password);
  setSession(res, token);
  return profile(user);
}));

// Вход из Telegram Mini App: подпись initData проверяется токеном бота.
app.post('/api/telegram', api(async (req, res) => {
  const tg = verifyInitData(req.body?.initData, config.telegramToken);
  if (!tg) throw new auth.AuthError('Не удалось проверить вход через Telegram');
  const user = users.byTelegram(tg.id);
  if (!user) return { user: null, needLink: true, suggestedLogin: tg.username || tg.first_name || '' };
  const token = auth.sessionFor(user);
  setSession(res, token);
  touchRegion(user, req.ip);
  return { ...profile(users.byId(user.id)), token };
}));

// Регистрация прямо из Telegram Mini App: логин на выбор, без пароля; аккаунт сразу привязан.
app.post('/api/telegram/register', api(async (req, res) => {
  auth.rateLimit(req.ip);
  const tg = verifyInitData(req.body?.initData, config.telegramToken);
  if (!tg) throw new auth.AuthError('Не удалось проверить вход через Telegram');
  if (users.byTelegram(tg.id)) throw new auth.AuthError('Этот Telegram уже привязан к аккаунту');
  const { user, token } = await auth.registerTelegram(req.body?.login);
  users.linkTelegram(tg.id, user.id);
  setSession(res, token);
  touchRegion(user, req.ip);
  return { ...profile(users.byId(user.id)), token };
}));

// «Забыл пароль»: одноразовый код приходит от бота в Telegram, привязанный к аккаунту.
const resetCodes = new Map(); // userId → { code, until, tries }
app.post('/api/reset/request', api(async req => {
  auth.rateLimit(req.ip);
  const user = users.byLogin(String(req.body?.login || '').trim());
  if (!user) { auth.noteFailure(req.ip); throw new auth.AuthError('Такого логина нет'); }
  const tgId = users.telegramOf(user.id);
  if (!tgId) throw new auth.AuthError('К этому аккаунту не привязан Telegram. Напишите создателю игры — он сбросит пароль.');
  const prev = resetCodes.get(user.id);
  if (prev && prev.sent > Date.now() - 60_000) throw new auth.AuthError('Код уже отправлен — подождите минуту');
  const code = String(crypto.randomInt(100000, 1000000));
  try {
    await sendTelegram(config.telegramToken, tgId, `Тысяча Благого: код для нового пароля — ${code}\nДействует 10 минут. Если это были не вы, просто ничего не делайте.`);
  } catch {
    throw new auth.AuthError(`Не получилось написать вам в Telegram. Откройте бота @${config.telegramBotName}, нажмите «Старт» и попробуйте снова.`);
  }
  resetCodes.set(user.id, { code, until: Date.now() + 10 * 60_000, tries: 0, sent: Date.now() });
  return { sent: true };
}));
app.post('/api/reset/confirm', api(async (req, res) => {
  auth.rateLimit(req.ip);
  const user = users.byLogin(String(req.body?.login || '').trim());
  const r = user && resetCodes.get(user.id);
  if (!r || r.until < Date.now()) throw new auth.AuthError('Код устарел — запросите новый');
  if (++r.tries > 5) { resetCodes.delete(user.id); throw new auth.AuthError('Слишком много попыток — запросите новый код'); }
  if (String(req.body?.code || '').trim() !== r.code) { auth.noteFailure(req.ip); throw new auth.AuthError('Неверный код'); }
  if (user.banned) throw new auth.AuthError('Аккаунт заблокирован');
  const token = await auth.resetPassword(user, req.body?.password);
  resetCodes.delete(user.id);
  setSession(res, token);
  return { ...profile(users.byId(user.id)) };
}));

app.post('/api/telegram/unlink', api(async req => {
  users.unlinkTelegram(needUser(req).id);
}));

app.post('/api/logout', api(async (req, res) => {
  auth.logout(tokenOf(req));
  setSession(res, '');
}));

/** День рождения: раз в год подарок 500 фишек и уведомление друзьям в Telegram. */
function birthdayCheck(user) {
  const s = users.settings(user);
  const { day } = moscow();
  if (!s.birthday || s.birthday !== day.slice(5)) return;
  if (!unlocks.add(user.id, 'bday:' + day.slice(0, 4))) return;
  addChips(user.id, 500);
  forgetFlair(user.id);
  for (const fid of friendIds(user.id)) notifyTg(fid, 'bday:' + user.id, `Сегодня день рождения у ${user.login}! Поздравьте и сыграйте партию: ${siteUrl()}`, 24 * 60);
}

app.get('/api/me', api(async req => {
  const user = currentUser(req);
  if (!user) return { user: null, bot: config.telegramBotName };
  touchRegion(user, req.ip);
  birthdayCheck(user);
  return profile(users.byId(user.id));
}));

app.post('/api/settings', api(async req => {
  const user = needUser(req);
  const p = profile(user);
  const s = { ...p.settings };
  const { deck, back, table, sound, showcase, subtitle, soundPack, effect, wreath, ownStyle, bigMode, ambience, gestures } = req.body || {};
  if (ownStyle !== undefined) s.ownStyle = !!ownStyle;
  if (bigMode !== undefined) s.bigMode = !!bigMode;
  if (gestures !== undefined) s.gestures = !!gestures;
  if (req.body?.coach !== undefined) s.coach = !!req.body.coach;
  if (req.body?.notifyTg !== undefined) s.notifyTg = !!req.body.notifyTg;
  if (req.body?.birthday !== undefined) {
    const b = String(req.body.birthday);
    if (b && !/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(b)) throw new auth.AuthError('Дата рождения: месяц и день');
    s.birthday = b || undefined;
    forgetFlair(user.id);
  }
  if (ambience !== undefined) {
    if (!['auto', 'none', 'snow', 'rain', 'fire'].includes(ambience)) throw new auth.AuthError('Нет такой атмосферы');
    s.ambience = ambience;
  }
  if (deck !== undefined) {
    if (!DECKS.includes(deck)) throw new auth.AuthError('Нет такой колоды');
    // Сезонная колода (deck.json → "season": [номера месяцев 1–12]) выбирается только в свой сезон.
    const info = JSON.parse(fs.readFileSync(path.join(PUBLIC, 'decks', deck, 'deck.json'), 'utf8'));
    if (Array.isArray(info.season) && !info.season.includes(new Date(Date.now() + 3 * 3600e3).getUTCMonth() + 1)) throw new auth.AuthError('Эта колода сезонная — она откроется в свой сезон');
    s.deck = deck;
  }
  if (back !== undefined) {
    const b = p.backs.find(x => x.id === back);
    if (!b) throw new auth.AuthError('Нет такой рубашки');
    if (!b.unlocked) throw new auth.AuthError('Эта рубашка ещё не открыта');
    s.back = back;
  }
  if (table !== undefined) {
    const t = p.tables.find(x => x.id === table);
    if (!t) throw new auth.AuthError('Нет такого стола');
    if (!t.unlocked) throw new auth.AuthError('Этот стол ещё не открыт');
    s.table = table;
  }
  if (sound !== undefined) s.sound = !!sound;
  if (soundPack !== undefined) s.soundPack = SOUND_PACKS.includes(soundPack) ? soundPack : (() => { throw new auth.AuthError('Нет такого набора звуков'); })();
  if (effect !== undefined) {
    if (!(effect in EFFECT_LOCK)) throw new auth.AuthError('Нет такой анимации');
    const need = EFFECT_LOCK[effect];
    if (need && !unlocks.list(user.id).some(u => u.item === 'ach:' + need)) throw new auth.AuthError('Эта анимация ещё не открыта');
    s.effect = effect;
  }
  if (showcase !== undefined) {
    s.showcase = cleanShowcase(user.id, showcase) ?? (() => { throw new auth.AuthError('Неверная витрина'); })();
    forgetFlair(user.id);
  }
  if (subtitle !== undefined) {
    s.subtitle = cleanSubtitle(user, String(subtitle)) ?? (() => { throw new auth.AuthError('Этот титул ещё не получен'); })();
    forgetFlair(user.id);
  }
  if (wreath !== undefined) {
    s.wreath = cleanWreath(user.id, String(wreath)) ?? (() => { throw new auth.AuthError('Этот венок ещё не открыт'); })();
    forgetFlair(user.id);
  }
  users.saveSettings(user.id, s);
  return { settings: s };
}));

app.get('/api/leaderboard', api(async () => ({ leaderboard: stats.leaderboard().map(r => ({ ...r, flair: flairOf(r.user_id) })), medals: medalBoard(), art: ART })));

const avatarCall = fn => api(async req => {
  const user = needUser(req);
  try { fn(user, req.body || {}); } catch (e) { if (e instanceof AvatarError) throw new auth.AuthError(e.message); throw e; }
  forgetFlair(user.id);
  return { avatar: avatarOf(users.byId(user.id)) };
});
app.post('/api/avatar', avatarCall((user, b) => chooseAvatar(user.id, String(b.id ?? ''))));
app.post('/api/avatar/photo', avatarCall((user, b) => savePhoto(user.id, b.data)));

app.post('/api/daily/claim', api(async req => {
  const user = needUser(req);
  const r = claim(user.id);
  forgetFlair(user.id);
  return { ...r, calendar: calendar(user.id) };
}));
app.get('/api/records', api(async () => records()));
const competeCall = fn => api(async req => {
  const user = needUser(req);
  try { return fn(user, req.body || {}) || {}; } catch (e) { if (e instanceof C.CompeteError) throw new auth.AuthError(e.message); throw e; }
});
app.get('/api/compete', competeCall(user => ({
  elo: C.eloOf(user.id), season: C.seasonOf(user.id), club: C.clubOf(user.id),
  eloTop: C.eloTop(20), seasonTop: C.seasonTop(undefined, 10), clubTop: C.clubTop(10), leagues: C.LEAGUES,
})));
app.post('/api/club/create', competeCall((user, b) => ({ club: C.createClub(user.id, b.name) })));
app.post('/api/club/join', competeCall((user, b) => ({ club: C.joinClub(user.id, b.code) })));
app.post('/api/club/leave', competeCall(user => { C.leaveClub(user.id); return { club: null }; }));
app.get('/api/collect', api(async req => {
  const user = needUser(req);
  return { album: K.albumOf(user.id), albumCards: K.ALBUM, travel: K.travelOf(user.id), mascot: K.mascotOf(users.byId(user.id)), mascots: K.MASCOTS, pets: K.mascotsOf(users.byId(user.id)), figures: K.figuresOf(user.id), figureKeys: K.FIGURE_KEYS };
}));
app.post('/api/mascot', api(async req => {
  const user = needUser(req);
  const id = String(req.body?.id ?? '');
  try { K.chooseMascot(users.byId(user.id), id); } catch (e) { throw new auth.AuthError(e.message); }
  users.saveSettings(user.id, { ...users.settings(user), mascot: id });
  forgetFlair(user.id);
  return { mascot: K.mascotOf(users.byId(user.id)) };
}));
app.get('/api/puzzle', api(async req => ({ puzzle: K.puzzleView(needUser(req).id) })));
app.post('/api/puzzle', api(async req => {
  const user = needUser(req);
  try { return { puzzle: K.answerPuzzle(user.id, String(req.body?.card ?? '')) }; } catch (e) { throw new auth.AuthError(e.message); }
}));
app.get('/api/history', api(async req => ({ games: gameHistory(needUser(req).id, 30) })));
// Графики статистики: партии и победы по месяцам (за год), очки последних 30 партий.
// Подарки друзьям и семейное древо.
const socialCall = fn => api(async req => { try { return await fn(needUser(req), req.body || {}); } catch (e) { if (e instanceof S.SocialError) throw new auth.AuthError(e.message); throw e; } });
app.post('/api/gift', socialCall((user, b) => {
  const to = users.byLogin(String(b.to || '')) || (() => { throw new S.SocialError('Такого игрока нет'); })();
  const g = S.sendGift(user.id, to.id, b.chips, b.text);
  const text = `${user.login} дарит вам ${g.chips} фишек${g.text ? `: «${g.text}»` : ''}`;
  io.to('user:' + to.id).emit('notice', { text: '🎁 ' + text });
  notifyTg(to.id, 'gift:' + user.id, `🎁 ${text}. ${siteUrl()}`, 1);
  return { chips: chipsOf(user.id) };
}));
app.get('/api/gifts', api(async req => ({ gifts: S.giftsOf(needUser(req).id) })));
app.get('/api/tree', api(async req => { needUser(req); return { tree: S.familyTree().map(u => ({ ...u, flair: flairOf(u.id) })) }; }));
app.post('/api/inviter', socialCall((user, b) => ({ inviter: S.setInviter(user.id, String(b.login || '')) })));
// Испытания в лобби: неделя (правила, награда, пройдено ли) и расклад дня (сыгран ли, таблица дня).
app.get('/api/challenges', api(async req => {
  const user = needUser(req);
  const { day } = moscow();
  const w = SOLO.weeklyOf(day);
  return {
    weekly: { title: w.title, desc: w.desc, prize: w.prize, done: unlocks.list(user.id).some(u => u.item === 'weekly:' + w.key) },
    daily: { day, score: SOLO.dailyPlayed(user.id, day), ...SOLO.dailyBoard(day) },
    creator: learnInfo(),
  };
}));
// Учебник пройден — 100 фишек один раз.
app.post('/api/tutorial', api(async req => {
  const user = needUser(req);
  const first = unlocks.add(user.id, 'tutorial:done');
  if (first) addChips(user.id, 100);
  return { reward: first ? 100 : 0 };
}));
// Подсказка за фишки — для тех, у кого бесплатные (первые 10 партий) кончились.
const HINT_PRICE = 20;
app.post('/api/hint', api(async req => {
  const user = needUser(req);
  const free = auth.isAdmin(user) || (Number(stats.get(user.id)?.games) || 0) < HINT_GAMES;
  if (free) return { chips: chipsOf(user.id), paid: 0 };
  if (chipsOf(user.id) < HINT_PRICE) throw new auth.AuthError(`Подсказка стоит ${HINT_PRICE} фишек — не хватает`);
  addChips(user.id, -HINT_PRICE);
  return { chips: chipsOf(user.id), paid: HINT_PRICE };
}));
app.get('/api/museum', api(async req => { needUser(req); return { museum: museum() }; }));
app.get('/api/charts', api(async req => ({ charts: chartsOf(needUser(req).id) })));
app.get('/api/h2h', api(async req => ({ opponents: headToHead(needUser(req).id) })));
// Профиль другого игрока: карточка, статистика, медали, талисманы и личный счёт против вас.
app.get('/api/player/:login', api(async req => {
  const me = needUser(req);
  const u = users.byLogin(String(req.params.login || ''));
  if (!u) throw new auth.AuthError('Такого игрока нет');
  const st = stats.get(u.id) || {};
  const pick = ['games', 'wins', 'round_wins', 'kantrame', 'points', 'best_round', 'best_streak', 'bridge_takes', 'swaps', 'play_seconds'];
  const ach = unlocks.list(u.id).filter(x => x.item.startsWith('ach:')).length;
  const vs = u.id === me.id ? null : headToHead(me.id).find(h => h.id === u.id) || { games: 0, wins: 0, losses: 0 };
  return {
    player: {
      login: u.login, since: u.created_at, flair: flairOf(u.id),
      stats: Object.fromEntries(pick.map(k => [k, Number(st[k]) || 0])), achievements: ach,
      medals: myMedals(u.id), pets: K.mascotsOf(u).list.filter(x => x.owned), elo: C.eloOf(u.id), vs,
    },
  };
}));
app.get('/api/year/:year', api(async req => yearSummary(needUser(req).id, Number(req.params.year) || new Date().getFullYear())));
app.get('/api/replay/:id', api(async req => {
  const user = needUser(req);
  const r = replayFor(user.id, Number(req.params.id), auth.isAdmin(user));
  if (!r) throw new auth.AuthError('Реплей не найден или недоступен');
  return { replay: r };
}));

app.post('/api/notices/seen', api(async req => {
  const user = needUser(req);
  notices.markSeen(user.id, Number(req.body?.upTo) || 0);
  return {};
}));

// ---------- WebSocket ----------
const server = http.createServer(app);
const io = new Server(server, { pingInterval: 20000, pingTimeout: 30000 });
const rooms = createRooms(io);

io.use((socket, next) => {
  const token = socket.handshake.auth?.token || auth.parseCookies(socket.handshake.headers.cookie)[auth.COOKIE];
  const user = auth.userFromToken(token);
  if (!user) return next(new Error('unauthorized'));
  socket.data.user = user;
  next();
});

// Метка сборки: меняется с каждым обновлением файлов интерфейса. Открытая страница (например, мини-приложение
// в Telegram) после переподключения сравнивает её со своей и перезагружается, чтобы не остаться со старым кодом.
const BUILD = (() => {
  const h = crypto.createHash('sha1');
  for (const dir of ['js', 'css']) for (const f of fs.readdirSync(path.join(PUBLIC, dir)).sort()) h.update(f + fs.readFileSync(path.join(PUBLIC, dir, f)));
  for (const f of fs.readdirSync(path.join(config.root, 'shared')).sort()) h.update(f + fs.readFileSync(path.join(config.root, 'shared', f)));
  return h.digest('hex').slice(0, 12);
})();
io.on('connection', socket => { socket.emit('build', BUILD); rooms.attach(socket, socket.data.user); });

updateMedals();
C.awardLastSeason();
setInterval(() => C.awardLastSeason(), 3600e3).unref();
server.listen(config.port, () => console.log(`1000play слушает :${config.port}`));
// Подарки от создателя — уже после запуска: ни одна ошибка тут не должна помешать игре подняться.
setTimeout(() => {
  try { applyTitleGrants(); } catch (e) { console.error('Титулы:', e); }
  applyQueenAvatars(forgetFlair).then(() => applyCustomAvatars(forgetFlair)).catch(e => console.error('Аватарки:', e));
}, 3000).unref?.();
startBot({ token: config.telegramToken, url: config.publicUrl });
