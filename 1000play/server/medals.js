// Живые медали: золото, серебро и бронза за рекорды. Медаль принадлежит тому, кто сейчас держит рекорд,
// и переходит к другому игроку, как только он его побьёт. При равенстве медаль остаётся у прежнего владельца.
import { db } from './db.js';

const ACH = "(SELECT COUNT(*) FROM unlocks x WHERE x.user_id = s.user_id AND x.item LIKE 'ach:%')";

export const NOMINATIONS = [
  { id: 'wins', name: 'Больше всего побед', unit: 'побед', expr: 's.wins' },
  { id: 'points', name: 'Очки за всё время', unit: 'очков', expr: 's.points' },
  { id: 'best_game', name: 'Рекорд партии', unit: 'очков за партию', expr: 'COALESCE(s.best_game, 0)' },
  { id: 'best_round', name: 'Рекорд раунда', unit: 'очков за раунд', expr: 's.best_round' },
  { id: 'best_streak', name: 'Серия побед', unit: 'побед подряд', expr: 's.best_streak' },
  { id: 'win_rate', name: 'Доля побед', unit: '% побед (от 20 партий)', expr: 'CAST(100.0 * s.wins / s.games AS INTEGER)', where: 's.games >= 20' },
  { id: 'round_wins', name: 'Закрыто раундов', unit: 'раундов', expr: 's.round_wins' },
  { id: 'kantrame', name: 'Король кантраме', unit: 'кантраме', expr: 's.kantrame' },
  { id: 'games', name: 'Завсегдатай', unit: 'партий', expr: 's.games' },
  { id: 'achievements', name: 'Коллекционер', unit: 'достижений', expr: ACH },
  { id: 'bridge_takes', name: 'Хозяин моста', unit: 'взятий из моста', expr: 's.bridge_takes' },
  { id: 'play_hours', name: 'Железное терпение', unit: 'часов за столом', expr: 's.play_seconds / 3600' },
];
export const PLACES = ['золото', 'серебро', 'бронза'];
const BY_ID = new Map(NOMINATIONS.map(n => [n.id, n]));

db.exec(`
CREATE TABLE IF NOT EXISTS medals (
  nomination TEXT NOT NULL,
  place INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  value INTEGER NOT NULL,
  since INTEGER NOT NULL,
  PRIMARY KEY (nomination, place)
);
CREATE TABLE IF NOT EXISTS notices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  seen INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS notices_user ON notices(user_id, seen);
`);

const candidates = new Map(NOMINATIONS.map(n => [n.id, db.prepare(
  `SELECT s.user_id AS userId, u.login, ${n.expr} AS value FROM stats s JOIN users u ON u.id = s.user_id
   WHERE u.banned = 0 AND s.games > 0 ${n.where ? 'AND ' + n.where : ''} AND ${n.expr} > 0
   ORDER BY value DESC LIMIT 12`,
)]));
const q = {
  holders: db.prepare('SELECT m.*, u.login FROM medals m JOIN users u ON u.id = m.user_id WHERE nomination = ? ORDER BY place'),
  all: db.prepare('SELECT m.*, u.login FROM medals m JOIN users u ON u.id = m.user_id ORDER BY nomination, place'),
  mine: db.prepare('SELECT * FROM medals WHERE user_id = ? ORDER BY place'),
  clear: db.prepare('DELETE FROM medals WHERE nomination = ?'),
  put: db.prepare('INSERT INTO medals (nomination, place, user_id, value, since) VALUES (?, ?, ?, ?, ?)'),
  notice: db.prepare('INSERT INTO notices (user_id, at, kind, text) VALUES (?, ?, ?, ?)'),
  unseen: db.prepare('SELECT id, at, kind, text FROM notices WHERE user_id = ? AND seen = 0 ORDER BY id'),
  seen: db.prepare('UPDATE notices SET seen = 1 WHERE user_id = ? AND id <= ?'),
};

/** Пересчитать одну номинацию. Возвращает уведомления [{ userId, kind, text }]. */
function updateOne(n, now) {
  const old = q.holders.all(n.id);
  const oldPlace = new Map(old.map(h => [h.user_id, h]));
  const list = candidates.get(n.id).all();
  // При равных значениях выше тот, кто держал медаль раньше (и место выше), потом — кто раньше зарегистрировался.
  list.sort((a, b) => b.value - a.value
    || (oldPlace.get(a.userId)?.place ?? 9) - (oldPlace.get(b.userId)?.place ?? 9)
    || a.userId - b.userId);
  const top = list.slice(0, 3);
  const same = top.length === old.length && top.every((c, i) => old[i].user_id === c.userId && old[i].value === c.value);
  if (same) return [];
  q.clear.run(n.id);
  top.forEach((c, i) => {
    const prev = oldPlace.get(c.userId);
    q.put.run(n.id, i, c.userId, c.value, prev && prev.place === i ? prev.since : now);
  });

  const out = [];
  const say = (userId, kind, text) => out.push({ id: Number(q.notice.run(userId, now, kind, text).lastInsertRowid), userId, kind, text });
  top.forEach((c, i) => {
    const prev = oldPlace.get(c.userId);
    if (!prev) say(c.userId, 'medal', `Новая медаль: ${PLACES[i]} в номинации «${n.name}» (${c.value} ${n.unit}).`);
    else if (i < prev.place) say(c.userId, 'medal', `Вы поднялись на ${PLACES[i]} в номинации «${n.name}» (${c.value} ${n.unit}).`);
  });
  for (const h of old) {
    const i = top.findIndex(c => c.userId === h.user_id);
    const by = top[h.place]?.login;
    if (i < 0) say(h.user_id, 'medal-lost', `Вашу медаль (${PLACES[h.place]}) в номинации «${n.name}» забрал ${by || 'другой игрок'}. Отыграйтесь!`);
    else if (i > h.place) say(h.user_id, 'medal-lost', `${by || 'Другой игрок'} обошёл вас в номинации «${n.name}»: у вас теперь ${PLACES[i]}.`);
  }
  return out;
}

export function updateMedals(now = Date.now()) {
  return db.transaction(() => NOMINATIONS.flatMap(n => updateOne(n, now)))();
}

/** Все номинации с владельцами — для рейтинга. */
export function medalBoard() {
  const rows = q.all.all();
  return NOMINATIONS.map(n => ({
    id: n.id, name: n.name, unit: n.unit,
    holders: rows.filter(r => r.nomination === n.id).map(r => ({ place: r.place, login: r.login, value: r.value, since: r.since })),
  }));
}

/** Медали игрока — для профиля. */
export const myMedals = userId => q.mine.all(userId).map(r => ({ id: r.nomination, name: BY_ID.get(r.nomination)?.name, unit: BY_ID.get(r.nomination)?.unit, place: r.place, value: r.value, since: r.since }));

export const notices = {
  unseen: userId => q.unseen.all(userId),
  markSeen: (userId, upTo) => q.seen.run(userId, upTo),
};
