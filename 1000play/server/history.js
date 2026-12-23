// История партий игрока, реплеи (кадр на каждый ход), личные встречи и итоги года.
import zlib from 'node:zlib';
import { db } from './db.js';

db.exec(`
CREATE TABLE IF NOT EXISTS replays (
  id   INTEGER PRIMARY KEY AUTOINCREMENT,
  at   INTEGER NOT NULL,
  data BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS user_games (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  finished_at INTEGER NOT NULL,
  room        TEXT NOT NULL,
  won         INTEGER NOT NULL,
  total       INTEGER NOT NULL,
  rounds      INTEGER NOT NULL,
  target      INTEGER NOT NULL,
  chaos       INTEGER NOT NULL,
  best_round  INTEGER NOT NULL,
  kantrame    INTEGER NOT NULL,
  players     TEXT NOT NULL,
  replay_id   INTEGER
);
CREATE INDEX IF NOT EXISTS user_games_user ON user_games(user_id, finished_at);
`);

const MAX_REPLAYS = 3000; // старые реплеи удаляются, история партий остаётся

/** Кадр реплея: состояние стола в начале хода (все руки открыты). */
export function frame(game) {
  const st = game.state;
  const ids = cards => cards.map(c => c.id).join(',');
  return {
    r: game.round, t: st.turn, d: game.dealer, m: st.mod || undefined, over: st.roundOver ? 1 : undefined,
    h: st.hands.map(ids), b: ids(st.bridge), k: st.deck.length,
    ml: st.melds.map(m => [m.owner, m.type === 'set' ? 's' : 'q', m.closed ? 1 : 0, m.slots.map(s => (s.card.joker ? `${s.card.id}:${s.as}` : s.card.id)).join(',')]),
    tot: game.players.map(p => p.total), log: st.log[st.log.length - 1],
  };
}

const q = {
  putReplay: db.prepare('INSERT INTO replays (at, data) VALUES (?, ?)'),
  getReplay: db.prepare('SELECT * FROM replays WHERE id = ?'),
  prune: db.prepare('DELETE FROM replays WHERE id <= (SELECT MAX(id) FROM replays) - ?'),
  putGame: db.prepare(`INSERT INTO user_games (user_id, finished_at, room, won, total, rounds, target, chaos, best_round, kantrame, players, replay_id)
    VALUES (@user, @at, @room, @won, @total, @rounds, @target, @chaos, @best, @kantrame, @players, @replay)`),
  mine: db.prepare('SELECT * FROM user_games WHERE user_id = ? ORDER BY finished_at DESC LIMIT ?'),
  canSee: db.prepare('SELECT 1 FROM user_games WHERE user_id = ? AND replay_id = ?'),
  year: db.prepare('SELECT * FROM user_games WHERE user_id = ? AND finished_at >= ? AND finished_at < ?'),
};

/**
 * Записать законченную партию: реплей (если есть кадры) и строку истории каждому человеку.
 * userIdOf(seat) → id или null. Возвращает id реплея.
 */
export function saveGame(room, userIdOf) {
  const g = room.game;
  let replayId = null;
  if (room.replay?.length) {
    const data = zlib.gzipSync(JSON.stringify({ name: room.name, target: g.target, chaos: g.chaos, players: g.players.map(p => ({ name: p.name, bot: p.bot })), winners: g.winners, frames: room.replay }));
    replayId = Number(q.putReplay.run(Date.now(), data).lastInsertRowid);
    q.prune.run(MAX_REPLAYS);
  }
  const players = g.players.map((p, i) => ({ id: userIdOf(i), name: p.name, total: p.total, bot: p.bot, won: g.winners.includes(i) }));
  const at = Date.now();
  g.players.forEach((p, i) => {
    const user = userIdOf(i);
    if (!user) return;
    const mine = g.rounds.map(r => r[i]);
    q.putGame.run({
      user, at, room: room.name, won: g.winners.includes(i) ? 1 : 0, total: p.total, rounds: g.round, target: g.target || 1000,
      chaos: g.chaos ? 1 : 0, best: mine.length ? Math.max(...mine) : 0, kantrame: g.track?.[i]?.kantrame || 0,
      players: JSON.stringify(players), replay: replayId,
    });
  });
  return replayId;
}

export const myGames = (userId, limit = 30) => q.mine.all(userId, limit).map(r => ({ ...r, players: JSON.parse(r.players) }));

export function replayFor(userId, id, admin = false) {
  if (!admin && !q.canSee.get(userId, id)) return null;
  const r = q.getReplay.get(id);
  return r ? JSON.parse(zlib.gunzipSync(r.data).toString('utf8')) : null;
}

/** Личные встречи: счёт против каждого живого соперника (по всем партиям, где вы играли вместе). */
export function headToHead(userId) {
  const map = new Map();
  for (const g of q.mine.all(userId, 100000)) {
    const players = JSON.parse(g.players);
    const meWon = !!g.won;
    for (const o of players) {
      if (!o.id || o.id === userId) continue;
      const h = map.get(o.id) || { id: o.id, login: o.name, games: 0, wins: 0, losses: 0, last: 0 };
      h.games++;
      if (meWon && !o.won) h.wins++;
      else if (o.won && !meWon) h.losses++;
      h.last = Math.max(h.last, g.finished_at);
      h.login = o.name;
      map.set(o.id, h);
    }
  }
  return [...map.values()].sort((a, b) => b.games - a.games || b.last - a.last);
}

/** Итоги года: всё, что игрок сыграл с 1 января по 31 декабря (по Москве — с запасом в 3 часа). */
export function yearSummary(userId, year) {
  const from = Date.UTC(year, 0, 1) - 3 * 3600e3, to = Date.UTC(year + 1, 0, 1) - 3 * 3600e3;
  const rows = q.year.all(userId, from, to).map(r => ({ ...r, players: JSON.parse(r.players) }));
  const opp = new Map();
  let bots = 0, chaos = 0, fast = 0;
  for (const r of rows) {
    for (const p of r.players) {
      if (p.id === userId) continue;
      if (p.bot) bots++;
      else opp.set(p.name, (opp.get(p.name) || 0) + 1);
    }
    chaos += r.chaos; fast += r.target === 500 ? 1 : 0;
  }
  const months = Array.from({ length: 12 }, () => 0);
  for (const r of rows) months[new Date(r.finished_at + 3 * 3600e3).getUTCMonth()]++;
  const best = rows.reduce((b, r) => (r.total > (b?.total ?? -1e9) ? r : b), null);
  const favorite = [...opp.entries()].sort((a, b) => b[1] - a[1])[0] || null;
  return {
    year, games: rows.length, wins: rows.filter(r => r.won).length, rounds: rows.reduce((a, r) => a + r.rounds, 0),
    points: rows.reduce((a, r) => a + r.total, 0), bestRound: rows.reduce((a, r) => Math.max(a, r.best_round), 0),
    kantrame: rows.reduce((a, r) => a + r.kantrame, 0), bestGame: best ? { total: best.total, room: best.room } : null,
    favorite: favorite ? { login: favorite[0], games: favorite[1] } : null, botGames: bots, chaos, fast, months,
    busiestMonth: rows.length ? months.indexOf(Math.max(...months)) : null,
  };
}

/** Данные для графиков профиля: по месяцам за последний год и очки последних 30 партий. */
const qCharts = db.prepare('SELECT finished_at, won, total, kantrame, best_round FROM user_games WHERE user_id = ? AND finished_at >= ? ORDER BY finished_at');
export function chartsOf(userId) {
  const rows = qCharts.all(userId, Date.now() - 365 * 864e5);
  const months = new Map();
  for (const r of rows) {
    const d = new Date(r.finished_at);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const m = months.get(key) || { month: key, games: 0, wins: 0, kantrame: 0 };
    m.games++; m.wins += r.won ? 1 : 0; m.kantrame += r.kantrame;
    months.set(key, m);
  }
  return { months: [...months.values()], last: rows.slice(-30).map(r => ({ at: r.finished_at, total: r.total, won: !!r.won, best: r.best_round })) };
}

// ---------- серия дней игры и музей рекордов ----------
const qDays = db.prepare('SELECT DISTINCT date(finished_at / 1000 + 10800, \'unixepoch\') AS d FROM user_games WHERE user_id = ? AND finished_at > ? ORDER BY d DESC');
/** Серия дней подряд с хотя бы одной партией (по Москве). Сегодня ещё не играл — серия считается со вчера. */
export function dayStreak(userId, now = Date.now()) {
  const days = new Set(qDays.all(userId, now - 400 * 864e5).map(r => r.d));
  const day = t => new Date(t + 3 * 3600e3).toISOString().slice(0, 10);
  let t = now, n = 0;
  if (!days.has(day(t))) t -= 864e5;
  while (days.has(day(t))) { n++; t -= 864e5; }
  return n;
}
const qMuseum = {
  bestRound: db.prepare('SELECT u.login, g.best_round AS v, g.finished_at AS at FROM user_games g JOIN users u ON u.id = g.user_id WHERE g.best_round > 0 ORDER BY g.best_round DESC, g.finished_at LIMIT 3'),
  bestGame: db.prepare('SELECT u.login, g.total AS v, g.finished_at AS at FROM user_games g JOIN users u ON u.id = g.user_id ORDER BY g.total DESC, g.finished_at LIMIT 3'),
  kantrame: db.prepare('SELECT u.login, g.kantrame AS v, g.finished_at AS at FROM user_games g JOIN users u ON u.id = g.user_id WHERE g.kantrame > 0 ORDER BY g.kantrame DESC, g.finished_at LIMIT 3'),
  fastest: db.prepare('SELECT u.login, g.rounds AS v, g.finished_at AS at FROM user_games g JOIN users u ON u.id = g.user_id WHERE g.won = 1 AND g.target = 1000 ORDER BY g.rounds, g.finished_at LIMIT 3'),
  longest: db.prepare('SELECT u.login, g.rounds AS v, g.finished_at AS at FROM user_games g JOIN users u ON u.id = g.user_id ORDER BY g.rounds DESC, g.finished_at LIMIT 3'),
  streak: db.prepare('SELECT u.login, s.best_streak AS v FROM stats s JOIN users u ON u.id = s.user_id WHERE s.best_streak > 0 ORDER BY s.best_streak DESC LIMIT 3'),
  bridge: db.prepare('SELECT u.login, s.bridge_takes AS v FROM stats s JOIN users u ON u.id = s.user_id WHERE s.bridge_takes > 0 ORDER BY s.bridge_takes DESC LIMIT 3'),
  games: db.prepare('SELECT u.login, s.games AS v FROM stats s JOIN users u ON u.id = s.user_id WHERE s.games > 0 ORDER BY s.games DESC LIMIT 3'),
};
/** Музей рекордов всех времён: по три лучших в каждой витрине. */
export function museum() {
  const H = [
    ['bestRound', 'Лучший раунд', 'очков за раунд'], ['bestGame', 'Лучшая партия', 'очков за партию'],
    ['kantrame', 'Больше всего кантраме за партию', 'кантраме'], ['fastest', 'Самая быстрая победа до 1000', 'раундов'],
    ['longest', 'Самая длинная партия', 'раундов'], ['streak', 'Самая длинная серия побед', 'побед подряд'],
    ['bridge', 'Хозяин моста', 'взятий из моста'], ['games', 'Завсегдатай', 'партий'],
  ];
  return H.map(([k, name, unit]) => ({ id: k, name, unit, top: qMuseum[k].all() }));
}
