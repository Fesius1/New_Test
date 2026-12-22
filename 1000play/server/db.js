// SQLite: аккаунты, сессии, статистика, разблокировки, история партий, снимки столов.
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

fs.mkdirSync(config.dataDir, { recursive: true });
export const db = new Database(path.join(config.dataDir, '1000play.sqlite'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id         INTEGER PRIMARY KEY,
  login      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pass_hash  TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  banned     INTEGER NOT NULL DEFAULT 0,
  country    TEXT,
  settings   TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS stats (
  user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  games      INTEGER NOT NULL DEFAULT 0,
  wins       INTEGER NOT NULL DEFAULT 0,
  rounds     INTEGER NOT NULL DEFAULT 0,
  round_wins INTEGER NOT NULL DEFAULT 0,
  kantrame   INTEGER NOT NULL DEFAULT 0,
  points     INTEGER NOT NULL DEFAULT 0,
  best_game  INTEGER
);
CREATE TABLE IF NOT EXISTS unlocks (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item    TEXT NOT NULL,
  at      INTEGER NOT NULL,
  PRIMARY KEY (user_id, item)
);
CREATE TABLE IF NOT EXISTS games (
  id          INTEGER PRIMARY KEY,
  room        TEXT NOT NULL,
  finished_at INTEGER NOT NULL,
  rounds      INTEGER NOT NULL,
  summary     TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS user_days (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day     TEXT NOT NULL,
  PRIMARY KEY (user_id, day)
);
CREATE TABLE IF NOT EXISTS user_visits (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day     TEXT NOT NULL,
  PRIMARY KEY (user_id, day)
);
CREATE TABLE IF NOT EXISTS user_opponents (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  opponent_id INTEGER NOT NULL,
  PRIMARY KEY (user_id, opponent_id)
);
CREATE TABLE IF NOT EXISTS telegram_links (
  tg_id   INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  at      INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS rooms (
  id   TEXT PRIMARY KEY,
  data TEXT NOT NULL
);
`);

// Миграция: нормализованный логин (SQLite NOCASE не понимает кириллицу — «Анна» и «анна» были бы разными).
export const normLogin = s => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase().replace(/ё/g, 'е');
{
  const cols = new Set(db.prepare('PRAGMA table_info(users)').all().map(c => c.name));
  if (!cols.has('avatar')) db.exec('ALTER TABLE users ADD COLUMN avatar TEXT'); // аватарка: g:<id> или p:<ext>:<версия>
  if (!cols.has('login_norm')) {
    db.exec('ALTER TABLE users ADD COLUMN login_norm TEXT');
    const upd = db.prepare('UPDATE users SET login_norm = ? WHERE id = ?');
    for (const u of db.prepare('SELECT id, login FROM users').all()) upd.run(normLogin(u.login), u.id);
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_login_norm ON users(login_norm)');
}

// Миграции: новые счётчики статистики.
const STAT_COLUMNS = ['games', 'wins', 'losses', 'win_streak', 'duel_wins', 'rounds', 'round_wins', 'kantrame', 'points', 'additions', 'bridge_takes', 'play_seconds', 'weekend_games', 'swaps', 'best_round', 'best_streak', 'bonus_xp'];
{
  const have = new Set(db.prepare('PRAGMA table_info(stats)').all().map(c => c.name));
  for (const c of STAT_COLUMNS) if (!have.has(c)) db.exec(`ALTER TABLE stats ADD COLUMN ${c} INTEGER NOT NULL DEFAULT 0`);
  db.exec('UPDATE stats SET best_streak = win_streak WHERE best_streak < win_streak'); // серия, начатая до появления рекорда
}

// Подготовленные запросы кешируются: каждый новый db.prepare держит нативную память до сборки мусора,
// и при частых вызовах (статистика после каждого хода) процесс заметно разрастался.
const prepared = new Map();
const stmt = sql => {
  let s = prepared.get(sql);
  if (!s) prepared.set(sql, (s = db.prepare(sql)));
  return s;
};

const q = {
  userByLogin: db.prepare('SELECT * FROM users WHERE login_norm = ?'),
  userById: db.prepare('SELECT * FROM users WHERE id = ?'),
  insertUser: db.prepare('INSERT INTO users (login, login_norm, pass_hash, created_at) VALUES (?, ?, ?, ?)'),
  insertStats: db.prepare('INSERT OR IGNORE INTO stats (user_id) VALUES (?)'),
  setPassword: db.prepare('UPDATE users SET pass_hash = ? WHERE id = ?'),
  setBanned: db.prepare('UPDATE users SET banned = ? WHERE id = ?'),
  setCountry: db.prepare('UPDATE users SET country = ? WHERE id = ?'),
  setSettings: db.prepare('UPDATE users SET settings = ? WHERE id = ?'),
  insertSession: db.prepare('INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)'),
  sessionUser: db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?'),
  deleteSession: db.prepare('DELETE FROM sessions WHERE token = ?'),
  deleteUserSessions: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
  stats: db.prepare('SELECT * FROM stats WHERE user_id = ?'),
  unlocks: db.prepare('SELECT item, at FROM unlocks WHERE user_id = ? ORDER BY at'),
  unlock: db.prepare('INSERT OR IGNORE INTO unlocks (user_id, item, at) VALUES (?, ?, ?)'),
  unlockDrop: db.prepare('DELETE FROM unlocks WHERE user_id = ? AND item = ?'),
  addGame: db.prepare('INSERT INTO games (room, finished_at, rounds, summary) VALUES (?, ?, ?, ?)'),
  history: db.prepare('SELECT * FROM games ORDER BY id DESC LIMIT ?'),
  leaderboard: db.prepare(`SELECT u.login, s.* FROM stats s JOIN users u ON u.id = s.user_id
    WHERE s.games > 0 AND u.banned = 0 ORDER BY s.wins DESC, s.points DESC LIMIT 50`),
  users: db.prepare(`SELECT u.id, u.login, u.created_at, u.banned, u.country, s.games, s.wins, s.points
    FROM users u LEFT JOIN stats s ON s.user_id = u.id ORDER BY u.id DESC LIMIT 500`),
  saveRoom: db.prepare('INSERT INTO rooms (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data'),
  deleteRoom: db.prepare('DELETE FROM rooms WHERE id = ?'),
  allRooms: db.prepare('SELECT data FROM rooms'),
};

export const users = {
  byLogin: login => q.userByLogin.get(normLogin(login)),
  byId: id => q.userById.get(id),
  create(login, passHash) {
    const id = Number(q.insertUser.run(login, normLogin(login), passHash, Date.now()).lastInsertRowid);
    q.insertStats.run(id);
    return q.userById.get(id);
  },
  setPassword: (id, hash) => q.setPassword.run(hash, id),
  setBanned: (id, banned) => { q.setBanned.run(banned ? 1 : 0, id); if (banned) q.deleteUserSessions.run(id); },
  setCountry: (id, country) => q.setCountry.run(country, id),
  settings: u => JSON.parse(u.settings || '{}'),
  saveSettings: (id, s) => q.setSettings.run(JSON.stringify(s), id),
  list: () => q.users.all(),
  byTelegram: tgId => stmt('SELECT u.* FROM telegram_links t JOIN users u ON u.id = t.user_id WHERE t.tg_id = ?').get(tgId),
  /** Привязать Telegram к аккаунту (перепривязка заменяет прежнюю связь с обеих сторон). */
  linkTelegram(tgId, userId) {
    stmt('DELETE FROM telegram_links WHERE tg_id = ? OR user_id = ?').run(tgId, userId);
    stmt('INSERT INTO telegram_links (tg_id, user_id, at) VALUES (?, ?, ?)').run(tgId, userId, Date.now());
  },
  unlinkTelegram: userId => stmt('DELETE FROM telegram_links WHERE user_id = ?').run(userId),
  hasTelegram: userId => !!stmt('SELECT 1 FROM telegram_links WHERE user_id = ?').get(userId),
  telegramOf: userId => stmt('SELECT tg_id FROM telegram_links WHERE user_id = ?').get(userId)?.tg_id ?? null,
};

export const sessions = {
  create: (token, userId) => q.insertSession.run(token, userId, Date.now()),
  user: token => (token ? q.sessionUser.get(token) : undefined),
  delete: token => q.deleteSession.run(token),
  dropUser: userId => stmt('DELETE FROM sessions WHERE user_id = ?').run(userId),
};

export const stats = {
  get: userId => q.stats.get(userId),
  /** Атомарное приращение счётчиков. */
  add: db.transaction((userId, delta) => {
    q.insertStats.run(userId);
    const cols = Object.keys(delta).filter(k => STAT_COLUMNS.includes(k) && !['win_streak', 'best_round', 'best_streak'].includes(k));
    if (cols.length) stmt(`UPDATE stats SET ${cols.map(c => `${c} = ${c} + @${c}`).join(', ')} WHERE user_id = @id`).run({ ...delta, id: userId });
    if (delta.best_game != null) stmt('UPDATE stats SET best_game = MAX(COALESCE(best_game, -1e9), ?) WHERE user_id = ?').run(delta.best_game, userId);
    if (delta.win_streak === 0) stmt('UPDATE stats SET win_streak = 0 WHERE user_id = ?').run(userId);
    else if (delta.win_streak) stmt('UPDATE stats SET win_streak = win_streak + ?, best_streak = MAX(best_streak, win_streak + ?) WHERE user_id = ?').run(delta.win_streak, delta.win_streak, userId);
    if (delta.best_round != null) stmt('UPDATE stats SET best_round = MAX(best_round, ?) WHERE user_id = ?').run(delta.best_round, userId);
  }),
  /** Отметить день визита; вернуть число разных дней визитов. */
  markVisit(userId, day) {
    stmt('INSERT OR IGNORE INTO user_visits (user_id, day) VALUES (?, ?)').run(userId, day);
    return stmt('SELECT COUNT(*) n FROM user_visits WHERE user_id = ?').get(userId).n;
  },
  /** Запомнить живых соперников; вернуть число разных соперников. */
  addOpponents(userId, ids) {
    const ins = stmt('INSERT OR IGNORE INTO user_opponents (user_id, opponent_id) VALUES (?, ?)');
    for (const id of ids) if (id !== userId) ins.run(userId, id);
    return stmt('SELECT COUNT(*) n FROM user_opponents WHERE user_id = ?').get(userId).n;
  },
  /** Отметить игровой день (по Москве) и вернуть длину текущей серии дней подряд. */
  markDay(userId, day) {
    stmt('INSERT OR IGNORE INTO user_days (user_id, day) VALUES (?, ?)').run(userId, day);
    const days = new Set(stmt('SELECT day FROM user_days WHERE user_id = ? ORDER BY day DESC LIMIT 60').all(userId).map(r => r.day));
    let n = 0;
    for (let d = new Date(day + 'T00:00:00Z'); days.has(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() - 1)) n++;
    return n;
  },
  leaderboard: () => q.leaderboard.all(),
};

export const unlocks = {
  list: userId => q.unlocks.all(userId),
  /** true, если открыто впервые. */
  add: (userId, item) => q.unlock.run(userId, item, Date.now()).changes > 0,
  remove: (userId, item) => q.unlockDrop.run(userId, item),
};

export const history = {
  add: (room, rounds, summary) => q.addGame.run(room, Date.now(), rounds, JSON.stringify(summary)),
  list: (limit = 100) => q.history.all(limit).map(r => ({ ...r, summary: JSON.parse(r.summary) })),
};

export const roomStore = {
  // Кадры реплея в сохранение стола не пишутся: стол сохраняется на каждом ходу, а кадры растут всю партию.
  save: room => q.saveRoom.run(room.id, JSON.stringify(room, (k, v) => (k === 'replay' || k === 'replayKey' ? undefined : v))),
  delete: id => q.deleteRoom.run(id),
  all: () => q.allRooms.all().map(r => JSON.parse(r.data)),
};
