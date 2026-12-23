// Соревнования: рейтинг Эло и лиги, месячные сезоны, семейные клубы, кубок по сетке.
import crypto from 'node:crypto';
import { db, unlocks, users } from './db.js';
import { ACHIEVEMENTS, moscow } from './achievements.js';

{
  const cols = new Set(db.prepare('PRAGMA table_info(users)').all().map(c => c.name));
  if (!cols.has('elo')) db.exec('ALTER TABLE users ADD COLUMN elo INTEGER NOT NULL DEFAULT 1200');
  if (!cols.has('elo_games')) db.exec('ALTER TABLE users ADD COLUMN elo_games INTEGER NOT NULL DEFAULT 0');
}
db.exec(`
CREATE TABLE IF NOT EXISTS season_points (
  season  TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  points  INTEGER NOT NULL DEFAULT 0,
  games   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (season, user_id)
);
CREATE TABLE IF NOT EXISTS clubs (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  name    TEXT NOT NULL,
  code    TEXT NOT NULL UNIQUE,
  owner   INTEGER NOT NULL,
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS club_members (
  club_id INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  joined  INTEGER NOT NULL,
  PRIMARY KEY (club_id, user_id)
);
CREATE TABLE IF NOT EXISTS cups (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  name    TEXT NOT NULL,
  owner   INTEGER NOT NULL,
  size    INTEGER NOT NULL,
  status  TEXT NOT NULL,          -- open | running | done
  data    TEXT NOT NULL,          -- { players: [userId], rounds: [[{ a, b, winner }]] }
  created INTEGER NOT NULL
);
`);

export class CompeteError extends Error {}
const fail = m => { throw new CompeteError(m); };
const BY_ID = new Map(ACHIEVEMENTS.map(a => [a.id, a]));
const give = (userId, id, out) => { if (unlocks.add(userId, 'ach:' + id)) out.push({ userId, achievement: BY_ID.get(id) }); };

// ---------- Эло и лиги ----------
export const BOT_ELO = { 1: 800, 2: 1000, 3: 1200, 4: 1400, 5: 1600 };
export const LEAGUES = [
  { id: 'bronze', name: 'Бронза', min: -1e9 }, { id: 'silver', name: 'Серебро', min: 1100 }, { id: 'gold', name: 'Золото', min: 1300 },
  { id: 'platinum', name: 'Платина', min: 1500 }, { id: 'diamond', name: 'Алмаз', min: 1700 },
];
export const leagueOf = elo => [...LEAGUES].reverse().find(l => elo >= l.min);
const qe = {
  get: db.prepare('SELECT id, elo, elo_games FROM users WHERE id = ?'),
  set: db.prepare('UPDATE users SET elo = ?, elo_games = elo_games + 1 WHERE id = ?'),
  top: db.prepare('SELECT id, login, elo, elo_games FROM users WHERE banned = 0 AND elo_games > 0 ORDER BY elo DESC LIMIT ?'),
};

/**
 * Эло по итогу партии: попарно, кто выше по очкам — выиграл у соседа, равные — ничья.
 * Боты участвуют с рейтингом своего уровня, но их рейтинг не меняется. K = 32 / (игроков − 1).
 * players: [{ userId | null, level, total }]. Возвращает [{ userId, before, after, league, promoted }].
 */
export function rateGame(players) {
  const n = players.length;
  if (n < 2) return [];
  const elo = players.map(p => (p.userId ? qe.get.get(p.userId)?.elo ?? 1200 : BOT_ELO[p.level] ?? 1200));
  const delta = players.map(() => 0);
  const K = 32 / (n - 1);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    if (i === j || !players[i].userId) continue;
    const exp = 1 / (1 + 10 ** ((elo[j] - elo[i]) / 400));
    const score = players[i].total > players[j].total ? 1 : players[i].total < players[j].total ? 0 : 0.5;
    delta[i] += K * (score - exp);
  }
  const out = [];
  players.forEach((p, i) => {
    if (!p.userId) return;
    const after = Math.round(elo[i] + delta[i]);
    qe.set.run(after, p.userId);
    const before = leagueOf(elo[i]), now = leagueOf(after);
    out.push({ userId: p.userId, before: elo[i], after, league: now, promoted: now.min > before.min ? now : null });
  });
  return out;
}
export const eloTop = (limit = 20) => qe.top.all(limit).map(r => ({ ...r, league: leagueOf(r.elo) }));
export const eloOf = userId => { const r = qe.get.get(userId); return r ? { elo: r.elo, games: r.elo_games, league: leagueOf(r.elo) } : null; };

// ---------- Сезоны (месяц по Москве) ----------
export const SEASON_LEVEL = 10, SEASON_LEVELS = 10;
export const seasonId = (date = new Date()) => moscow(date).day.slice(0, 7);
const prevSeason = s => { const [y, m] = s.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`; };
const qs = {
  add: db.prepare(`INSERT INTO season_points (season, user_id, points, games) VALUES (?, ?, ?, 1)
    ON CONFLICT(season, user_id) DO UPDATE SET points = points + excluded.points, games = games + 1`),
  get: db.prepare('SELECT * FROM season_points WHERE season = ? AND user_id = ?'),
  top: db.prepare(`SELECT s.user_id, u.login, s.points, s.games FROM season_points s JOIN users u ON u.id = s.user_id
    WHERE s.season = ? AND u.banned = 0 ORDER BY s.points DESC, s.games ASC LIMIT ?`),
};

/** Очки сезона за партию: победа 3, участие 1, кантраме +1 за каждое. */
export function seasonGame(userId, won, kantrame, season = seasonId()) {
  const pts = (won ? 3 : 1) + (kantrame || 0);
  const before = qs.get.get(season, userId)?.points || 0;
  qs.add.run(season, userId, pts);
  const out = [];
  if (before < SEASON_LEVEL * SEASON_LEVELS && before + pts >= SEASON_LEVEL * SEASON_LEVELS) give(userId, 'season_full', out);
  return { points: before + pts, gained: pts, unlocked: out };
}
export function seasonOf(userId, season = seasonId()) {
  const r = qs.get.get(season, userId) || { points: 0, games: 0 };
  return { season, points: r.points, games: r.games, level: Math.min(SEASON_LEVELS, Math.floor(r.points / SEASON_LEVEL)), next: SEASON_LEVEL };
}
export const seasonTop = (season = seasonId(), limit = 10) => qs.top.all(season, limit);

/** Чемпион прошлого сезона получает достижение (выдаётся при первом обращении в новом сезоне). */
export function awardLastSeason(season = seasonId()) {
  const out = [];
  const [first] = qs.top.all(prevSeason(season), 1);
  if (first && first.points > 0) give(first.user_id, 'season_champion', out);
  return out;
}

// ---------- Клубы ----------
const qc = {
  byCode: db.prepare('SELECT * FROM clubs WHERE code = ?'),
  byId: db.prepare('SELECT * FROM clubs WHERE id = ?'),
  put: db.prepare('INSERT INTO clubs (name, code, owner, created) VALUES (?, ?, ?, ?)'),
  myClub: db.prepare('SELECT c.* FROM club_members m JOIN clubs c ON c.id = m.club_id WHERE m.user_id = ?'),
  join: db.prepare('INSERT INTO club_members (club_id, user_id, joined) VALUES (?, ?, ?)'),
  leave: db.prepare('DELETE FROM club_members WHERE user_id = ?'),
  members: db.prepare(`SELECT u.id, u.login, u.elo, COALESCE(s.points, 0) AS season FROM club_members m JOIN users u ON u.id = m.user_id
    LEFT JOIN season_points s ON s.user_id = u.id AND s.season = ? WHERE m.club_id = ? ORDER BY season DESC, u.login_norm`),
  count: db.prepare('SELECT COUNT(*) n FROM club_members WHERE club_id = ?'),
  drop: db.prepare('DELETE FROM clubs WHERE id = ?'),
  top: db.prepare(`SELECT c.id, c.name, COUNT(m.user_id) AS members, COALESCE(SUM(s.points), 0) AS points FROM clubs c
    JOIN club_members m ON m.club_id = c.id LEFT JOIN season_points s ON s.user_id = m.user_id AND s.season = ?
    GROUP BY c.id ORDER BY points DESC, members DESC LIMIT ?`),
};
export const MAX_CLUB = 30;
const cleanName = s => String(s ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 30);

export function createClub(userId, name) {
  if (qc.myClub.get(userId)) fail('Вы уже в клубе: сначала выйдите из него');
  const n = cleanName(name) || fail('Назовите клуб');
  const code = crypto.randomBytes(4).toString('hex').toUpperCase();
  const id = Number(qc.put.run(n, code, userId, Date.now()).lastInsertRowid);
  qc.join.run(id, userId, Date.now());
  return clubOf(userId);
}
export function joinClub(userId, code) {
  if (qc.myClub.get(userId)) fail('Вы уже в клубе: сначала выйдите из него');
  const c = qc.byCode.get(String(code ?? '').trim().toUpperCase()) || fail('Клуба с таким кодом нет');
  if (qc.count.get(c.id).n >= MAX_CLUB) fail(`В клубе уже ${MAX_CLUB} человек`);
  qc.join.run(c.id, userId, Date.now());
  return clubOf(userId);
}
export function leaveClub(userId) {
  const c = qc.myClub.get(userId) || fail('Вы не в клубе');
  qc.leave.run(userId);
  if (!qc.count.get(c.id).n) qc.drop.run(c.id);
}
export function clubOf(userId) {
  const c = qc.myClub.get(userId);
  if (!c) return null;
  const members = qc.members.all(seasonId(), c.id);
  return { id: c.id, name: c.name, code: c.code, owner: c.owner === userId, members, points: members.reduce((a, m) => a + m.season, 0) };
}
export const clubTop = (limit = 10) => qc.top.all(seasonId(), limit);
const sameClub = (a, b) => { const x = qc.myClub.get(a), y = qc.myClub.get(b); return !!x && x.id === y?.id; };

// ---------- Кубок: сетка дуэлей до 500 ----------
const qk = {
  put: db.prepare('INSERT INTO cups (name, owner, size, status, data, created) VALUES (?, ?, ?, ?, ?, ?)'),
  get: db.prepare('SELECT * FROM cups WHERE id = ?'),
  save: db.prepare('UPDATE cups SET status = ?, data = ? WHERE id = ?'),
  list: db.prepare("SELECT * FROM cups WHERE status != 'done' OR created > ? ORDER BY created DESC LIMIT 20"),
  del: db.prepare('DELETE FROM cups WHERE id = ?'),
};
const login = id => users.byId(id)?.login || '?';
function cupView(row, me) {
  const d = JSON.parse(row.data);
  return {
    id: row.id, name: row.name, size: row.size, status: row.status, owner: row.owner === me, ownerLogin: login(row.owner),
    players: d.players.map(id => ({ id, login: login(id) })), joined: d.players.includes(me), club: d.club || null,
    rounds: (d.rounds || []).map(r => r.map(m => ({ ...m, aLogin: m.a ? login(m.a) : null, bLogin: m.b ? login(m.b) : null, mine: m.a === me || m.b === me }))),
    champion: d.champion ? login(d.champion) : null,
  };
}
export const cupsFor = me => qk.list.all(Date.now() - 7 * 86400e3).map(r => cupView(r, me)).filter(c => !c.club || c.club === qc.myClub.get(me)?.id);

export function createCup(me, { name, size, clubOnly } = {}) {
  const n = cleanName(name) || `Кубок ${login(me)}`;
  const s = [4, 8].includes(Number(size)) ? Number(size) : 4;
  const club = clubOnly ? (qc.myClub.get(me) || fail('Чтобы сделать кубок клуба, вступите в клуб'))?.id : null;
  const id = Number(qk.put.run(n, me, s, 'open', JSON.stringify({ players: [me], rounds: [], club }), Date.now()).lastInsertRowid);
  return cupView(qk.get.get(id), me);
}
export function joinCup(me, id) {
  const row = qk.get.get(id) || fail('Нет такого кубка');
  const d = JSON.parse(row.data);
  if (row.status !== 'open') fail('Набор в кубок закрыт');
  if (d.club && qc.myClub.get(me)?.id !== d.club) fail('Это кубок клуба: сначала вступите в клуб');
  if (d.players.includes(me)) fail('Вы уже в кубке');
  if (d.players.length >= row.size) fail('Мест нет');
  d.players.push(me);
  if (d.players.length === row.size) start(row, d);
  else qk.save.run(row.status, JSON.stringify(d), row.id);
  return cupView(qk.get.get(id), me);
}
export function leaveCup(me, id) {
  const row = qk.get.get(id) || fail('Нет такого кубка');
  const d = JSON.parse(row.data);
  if (row.status !== 'open') fail('Кубок уже идёт');
  if (row.owner === me) { qk.del.run(id); return null; }
  d.players = d.players.filter(x => x !== me);
  qk.save.run(row.status, JSON.stringify(d), row.id);
  return cupView(qk.get.get(id), me);
}
/** Старт: случайная посадка в сетку. */
function start(row, d) {
  const p = [...d.players];
  for (let i = p.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [p[i], p[j]] = [p[j], p[i]]; }
  const first = [];
  for (let i = 0; i < p.length; i += 2) first.push({ a: p[i], b: p[i + 1], winner: null });
  d.rounds = [first];
  qk.save.run('running', JSON.stringify(d), row.id);
}
/** Матч, который сейчас может сыграть игрок: { cupId, round, index, opponent } или null. */
export function myMatch(me, cupId) {
  const row = qk.get.get(cupId) || fail('Нет такого кубка');
  const d = JSON.parse(row.data);
  if (row.status !== 'running') fail('Кубок не идёт');
  const round = d.rounds.length - 1;
  const index = d.rounds[round].findIndex(m => !m.winner && (m.a === me || m.b === me));
  if (index < 0) fail('Сейчас у вас нет матча в этом кубке');
  const m = d.rounds[round][index];
  return { cupId, round, index, opponent: m.a === me ? m.b : m.a, name: `${row.name}: ${['1/4', '1/2', 'финал'][Math.max(0, 3 - Math.log2(row.size) + round)] || 'матч'}` };
}
/** Итог матча кубка. Возвращает уведомления [{ userId, text }] и достижения. */
export function cupResult(mode, winnerId) {
  const row = qk.get.get(mode.cupId);
  if (!row || row.status !== 'running') return { notes: [], unlocked: [] };
  const d = JSON.parse(row.data);
  const m = d.rounds[mode.round]?.[mode.index];
  if (!m || m.winner || ![m.a, m.b].includes(winnerId)) return { notes: [], unlocked: [] };
  m.winner = winnerId;
  const notes = [{ userId: m.a, text: '' }, { userId: m.b, text: '' }].map(n => ({ userId: n.userId, text: n.userId === winnerId ? `Кубок «${row.name}»: матч выигран, вы проходите дальше!` : `Кубок «${row.name}»: матч проигран. Спасибо за игру!` }));
  const unlocked = [];
  const cur = d.rounds[mode.round];
  if (cur.every(x => x.winner)) {
    if (cur.length === 1) {
      d.champion = winnerId;
      notes.push({ userId: winnerId, text: `Вы выиграли Кубок «${row.name}»!` });
      give(winnerId, 'cup_winner', unlocked);
      qk.save.run('done', JSON.stringify(d), row.id);
      return { notes, unlocked };
    }
    const next = [];
    for (let i = 0; i < cur.length; i += 2) next.push({ a: cur[i].winner, b: cur[i + 1].winner, winner: null });
    d.rounds.push(next);
  }
  qk.save.run('running', JSON.stringify(d), row.id);
  return { notes, unlocked };
}
export { sameClub };
