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
import { BOT_LEVELS } from './bot/index.js';

await initGeo();

const PUBLIC = path.join(config.root, 'public');
const BACKS = JSON.parse(fs.readFileSync(path.join(PUBLIC, 'backs', 'backs.json'), 'utf8'));
const DECKS = fs.readdirSync(path.join(PUBLIC, 'decks')).filter(d => fs.existsSync(path.join(PUBLIC, 'decks', d, 'deck.json')));

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback');
app.use(express.json({ limit: '20kb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:; frame-ancestors 'none'");
  next();
});

// Общий модуль правил отдаётся браузеру как есть.
app.use('/shared', express.static(path.join(config.root, 'shared')));
app.use(express.static(PUBLIC, { extensions: ['html'], maxAge: '1h' }));
app.get('/godeye', (req, res) => res.sendFile(path.join(PUBLIC, 'godeye.html')));
app.get('/healthz', (req, res) => res.json({ ok: true }));

const tokenOf = req => auth.parseCookies(req.headers.cookie)[auth.COOKIE];
const currentUser = req => auth.userFromToken(tokenOf(req));
const api = fn => async (req, res) => {
  try { res.json({ ok: true, ...(await fn(req, res)) }); }
  catch (e) {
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
  const backs = BACKS.map(b => ({
    ...b,
    unlocked: b.group === 'base' || (b.achievement && has.has('ach:' + b.achievement)) ||
      (b.region && (has.has('region:' + b.region))),
  }));
  return {
    user: { id: user.id, login: user.login, admin: auth.isAdmin(user), country: user.country },
    settings: { deck: 'classic', back: 'classic-red', sound: true, ...users.settings(user) },
    stats: stats.get(user.id),
    achievements: ACHIEVEMENTS.map(a => ({ ...a, unlocked: has.has('ach:' + a.id) })),
    backs,
    botLevels: BOT_LEVELS,
    decks: DECKS.map(id => ({ id, ...JSON.parse(fs.readFileSync(path.join(PUBLIC, 'decks', id, 'deck.json'), 'utf8')) })),
  };
}

function setSession(res, token) { res.setHeader('Set-Cookie', auth.sessionCookie(token)); }

app.post('/api/register', api(async (req, res) => {
  auth.rateLimit(req.ip);
  const { user, token } = await auth.register(req.body?.login, req.body?.password);
  setSession(res, token);
  touchRegion(user, req.ip);
  return profile(users.byId(user.id));
}));

app.post('/api/login', api(async (req, res) => {
  auth.rateLimit(req.ip);
  const { user, token } = await auth.login(req.body?.login, req.body?.password);
  setSession(res, token);
  touchRegion(user, req.ip);
  return profile(users.byId(user.id));
}));

app.post('/api/admin-setup', api(async (req, res) => {
  auth.rateLimit(req.ip);
  const { user, token } = await auth.adminSetup(req.body?.token, req.body?.password);
  setSession(res, token);
  return profile(user);
}));

app.post('/api/logout', api(async (req, res) => {
  auth.logout(tokenOf(req));
  setSession(res, '');
}));

app.get('/api/me', api(async req => {
  const user = currentUser(req);
  if (!user) return { user: null };
  touchRegion(user, req.ip);
  return profile(users.byId(user.id));
}));

app.post('/api/settings', api(async req => {
  const user = needUser(req);
  const p = profile(user);
  const s = { ...p.settings };
  const { deck, back, sound } = req.body || {};
  if (deck !== undefined) {
    if (!DECKS.includes(deck)) throw new auth.AuthError('Нет такой колоды');
    s.deck = deck;
  }
  if (back !== undefined) {
    const b = p.backs.find(x => x.id === back);
    if (!b) throw new auth.AuthError('Нет такой рубашки');
    if (!b.unlocked) throw new auth.AuthError('Эта рубашка ещё не открыта');
    s.back = back;
  }
  if (sound !== undefined) s.sound = !!sound;
  users.saveSettings(user.id, s);
  return { settings: s };
}));

app.get('/api/leaderboard', api(async () => ({ leaderboard: stats.leaderboard() })));

// ---------- WebSocket ----------
const server = http.createServer(app);
const io = new Server(server, { pingInterval: 20000, pingTimeout: 30000 });
const rooms = createRooms(io);

io.use((socket, next) => {
  const user = auth.userFromToken(auth.parseCookies(socket.handshake.headers.cookie)[auth.COOKIE]);
  if (!user) return next(new Error('unauthorized'));
  socket.data.user = user;
  next();
});

io.on('connection', socket => rooms.attach(socket, socket.data.user));

server.listen(config.port, () => console.log(`1000play слушает :${config.port}`));
