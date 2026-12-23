// Календарь входа (награда за серию дней) и рекорды дня (лучший раунд, кантраме, улов из моста).
// День — по Москве; в полночь серия ждёт следующего дня, а рекорды начинаются заново.
import { db, stats, unlocks, users } from './db.js';
import { ACHIEVEMENTS, moscow } from './achievements.js';

db.exec(`
CREATE TABLE IF NOT EXISTS daily_claims (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day     TEXT NOT NULL,
  streak  INTEGER NOT NULL,
  xp      INTEGER NOT NULL,
  at      INTEGER NOT NULL,
  PRIMARY KEY (user_id, day)
);
CREATE TABLE IF NOT EXISTS daily_records (
  day     TEXT NOT NULL,
  kind    TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  value   INTEGER NOT NULL,
  at      INTEGER NOT NULL,
  PRIMARY KEY (day, kind)
);
`);

const BY_ID = new Map(ACHIEVEMENTS.map(a => [a.id, a]));
/** Опыт за день серии: растёт к седьмому дню, дальше неделя повторяется. */
export const DAY_XP = [10, 15, 20, 25, 30, 40, 60];

const shiftDay = (day, d) => { const t = new Date(day + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + d); return t.toISOString().slice(0, 10); };
const q = {
  claim: db.prepare('SELECT * FROM daily_claims WHERE user_id = ? AND day = ?'),
  put: db.prepare('INSERT INTO daily_claims (user_id, day, streak, xp, at) VALUES (?, ?, ?, ?, ?)'),
  record: db.prepare('SELECT r.*, u.login FROM daily_records r JOIN users u ON u.id = r.user_id WHERE r.day = ? AND r.kind = ?'),
  setRecord: db.prepare(`INSERT INTO daily_records (day, kind, user_id, value, at) VALUES (@day, @kind, @user, @value, @at)
    ON CONFLICT(day, kind) DO UPDATE SET user_id = @user, value = @value, at = @at WHERE @value > daily_records.value`),
};

/** Состояние календаря для профиля: серия, забрана ли награда сегодня, неделя-полоска. */
export function calendar(userId, day = moscow().day) {
  const today = q.claim.get(userId, day);
  const prev = q.claim.get(userId, shiftDay(day, -1));
  const streak = today ? today.streak : prev ? prev.streak + 1 : 1; // сегодняшний (или будущий) номер дня серии
  const pos = (streak - 1) % 7; // место в неделе
  const week = DAY_XP.map((xp, i) => ({ xp, state: i < pos ? 'done' : i === pos ? (today ? 'done' : 'today') : 'next' }));
  return { day, streak, claimed: !!today, xp: DAY_XP[pos], week, toMonth: Math.max(0, 30 - streak) };
}

/** Забрать награду дня. Возвращает { xp, streak, unlocked: [достижения] }. */
export function claim(userId, day = moscow().day) {
  return db.transaction(() => {
    const c = calendar(userId, day);
    if (c.claimed) return { already: true, ...c };
    q.put.run(userId, day, c.streak, c.xp, Date.now());
    stats.add(userId, { bonus_xp: c.xp });
    const unlocked = [];
    for (const [need, id] of [[7, 'login_7'], [30, 'login_30']]) {
      if (c.streak >= need && unlocks.add(userId, 'ach:' + id)) unlocked.push(BY_ID.get(id));
    }
    return { xp: c.xp, streak: c.streak, unlocked };
  })();
}

// ---------- рекорды дня ----------
export const RECORDS = [
  { kind: 'round', name: 'Лучший раунд', unit: 'очков' },
  { kind: 'kantrame', name: 'Самое крупное кантраме', unit: 'очков' },
  { kind: 'bridge', name: 'Улов из моста', unit: 'карт за раз' },
];

export function records(day = moscow().day) {
  const pack = d => RECORDS.map(r => {
    const x = q.record.get(d, r.kind);
    return { ...r, login: x?.login || null, value: x?.value ?? null };
  });
  return { day, today: pack(day), yesterday: pack(shiftDay(day, -1)) };
}

/**
 * События партии → рекорды дня. userIdOf(seat) → id или null (боты в рекорды не попадают).
 * Возвращает [{ userId, kind, value, prev }] — побитые рекорды (для уведомлений и достижения).
 */
export function updateRecords(game, events, userIdOf, day = moscow().day) {
  const beaten = [];
  const offer = (kind, seat, value) => {
    const user = userIdOf(seat);
    if (!user || !(value > 0)) return;
    const before = q.record.get(day, kind);
    if (before && before.value >= value) return;
    q.setRecord.run({ day, kind, user, value, at: Date.now() });
    beaten.push({ userId: user, kind, value, prevUser: before?.user_id ?? null, prevLogin: before?.login ?? null });
  };
  for (const ev of events) {
    if (ev.type === 'bridge') offer('bridge', ev.seat, ev.count);
    if (ev.type === 'roundEnd') {
      for (const s of ev.scores) if (!s.out) offer('round', s.seat, s.score);
      if (ev.kantrame && ev.winner != null) offer('kantrame', ev.winner, ev.scores[ev.winner].score);
    }
  }
  const out = [];
  for (const b of beaten) {
    if (unlocks.add(b.userId, 'ach:day_record')) out.push({ userId: b.userId, achievement: BY_ID.get('day_record') });
  }
  return { beaten, unlocked: out, login: id => users.byId(id)?.login };
}
