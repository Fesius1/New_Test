// Одиночная игра против ботов: кампания «Путь к Тысяче» (10 этапов с персонажами) и лестница ботов (уровни 1→5 подряд).
import { db, unlocks } from './db.js';
import { ACHIEVEMENTS } from './achievements.js';

db.exec(`
CREATE TABLE IF NOT EXISTS solo (
  user_id  INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  stage    INTEGER NOT NULL DEFAULT 1,   -- следующий этап кампании (11 — пройдена)
  ladder   INTEGER NOT NULL DEFAULT 1,   -- текущая ступень лестницы (1–5)
  ladder_best INTEGER NOT NULL DEFAULT 0, -- лучшая пройденная ступень
  ladder_wins INTEGER NOT NULL DEFAULT 0  -- сколько раз лестница пройдена целиком
);
`);

/** Этапы кампании: кто сидит за столом, до скольких очков, хаос. Персонажи — server/bot/personas.js. */
export const CAMPAIGN = [
  { title: 'Дача у бабушки', story: 'Летний вечер, веранда, пироги. Бабушка Зина учит играть.', bots: ['zina'], target: 500 },
  { title: 'Дед Семёныч', story: 'Дед помнит, как играли на спички. Не поддавайтесь его байкам.', bots: ['semenych'], target: 500 },
  { title: 'Купе поезда', story: 'Москва — Самара. Попутчик Витя и тётя Валя достают колоду.', bots: ['vitya', 'valya'], target: 500 },
  { title: 'Студенческая общага', story: 'Костя посчитал вероятности. Посмотрим, помогут ли они ему.', bots: ['kostya'], target: 1000 },
  { title: 'Вечер хаоса', story: 'Клоун Жужа приносит особые правила на каждый раунд.', bots: ['zhuzha', 'kostya'], target: 500, chaos: true },
  { title: 'Клуб на Арбате', story: 'Жора играет чисто. Говорят.', bots: ['zhora'], target: 1000 },
  { title: 'Профессорский стол', story: 'Профессор разбирает каждую партию. Дайте ему что разбирать.', bots: ['professor', 'valya', 'zhora'], target: 1000 },
  { title: 'Большая игра', story: 'За стол садится Маэстро. Каждый ход — как нота.', bots: ['maestro', 'professor'], target: 1000 },
  { title: 'Турнир мастеров', story: 'Мастера и хаос в одной партии.', bots: ['zhora', 'professor', 'maestro'], target: 1000, chaos: true },
  { title: 'Гроссмейстер Фёдор', story: 'Финал. Он видит почти всё. Почти.', bots: ['fedor'], target: 1000 },
];
export const LADDER_TOP = 5;

const BY_ID = new Map(ACHIEVEMENTS.map(a => [a.id, a]));
const q = {
  get: db.prepare('SELECT * FROM solo WHERE user_id = ?'),
  ensure: db.prepare('INSERT OR IGNORE INTO solo (user_id) VALUES (?)'),
  stage: db.prepare('UPDATE solo SET stage = ? WHERE user_id = ?'),
  ladder: db.prepare('UPDATE solo SET ladder = ?, ladder_best = MAX(ladder_best, ?), ladder_wins = ladder_wins + ? WHERE user_id = ?'),
};

export function soloOf(userId) {
  q.ensure.run(userId);
  const r = q.get.get(userId);
  return {
    stage: r.stage, ladder: r.ladder, ladderBest: r.ladder_best, ladderWins: r.ladder_wins,
    campaign: CAMPAIGN.map((s, i) => ({ n: i + 1, title: s.title, story: s.story, bots: s.bots, target: s.target, chaos: !!s.chaos, done: i + 1 < r.stage, open: i + 1 <= r.stage })),
  };
}

/**
 * Итог одиночной партии. mode: { kind: 'campaign', stage } | { kind: 'ladder', level }.
 * Возвращает { text, unlocked: [достижения] } для уведомления.
 */
export function soloResult(userId, mode, won) {
  if (!['campaign', 'ladder', 'creator'].includes(mode.kind)) return { text: null, unlocked: [] };
  const s = soloOf(userId);
  const unlocked = [];
  const give = id => { if (unlocks.add(userId, 'ach:' + id)) unlocked.push(BY_ID.get(id)); };
  let text;
  if (mode.kind === 'campaign') {
    const st = CAMPAIGN[mode.stage - 1];
    if (won && mode.stage === s.stage) {
      q.stage.run(s.stage + 1, userId);
      text = mode.stage === CAMPAIGN.length ? 'Путь к Тысяче пройден! Вы победили Гроссмейстера Фёдора.' : `Этап «${st.title}» пройден! Открыт следующий: «${CAMPAIGN[mode.stage].title}».`;
      if (mode.stage >= 5) give('campaign_half');
      if (mode.stage === CAMPAIGN.length) give('campaign_done');
    } else text = won ? `Этап «${st.title}» сыгран ещё раз — победа!` : `Этап «${st.title}» не пройден. Попробуйте ещё раз!`;
  } else if (mode.kind === 'creator') {
    // Испытание «Победи создателя»: дуэль до 1000 с ботом в стиле Fesius (уровень Гроссмейстера).
    text = won ? 'Вы победили Создателя! Такое удаётся немногим.' : 'Создатель победил. Реванш?';
    if (won) give('beat_creator');
  } else {
    if (mode.level !== s.ladder) return { text: null, unlocked };
    if (won) {
      const top = mode.level === LADDER_TOP;
      q.ladder.run(top ? 1 : mode.level + 1, mode.level, top ? 1 : 0, userId);
      text = top ? 'Лестница пройдена: все пять уровней подряд!' : `Ступень ${mode.level} взята. Дальше — уровень ${mode.level + 1}.`;
      if (top) give('ladder_top');
    } else {
      q.ladder.run(1, 0, 0, userId);
      text = `Лестница: поражение на ступени ${mode.level}. Начинаем снова с первой.`;
    }
  }
  return { text, unlocked };
}

// ---------- расклад дня: одна и та же сдача у всех, один раунд против Мастера ----------
db.exec(`CREATE TABLE IF NOT EXISTS daily_deal (
  day     TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  score   INTEGER NOT NULL,
  at      INTEGER NOT NULL,
  PRIMARY KEY (day, user_id)
)`);
const qd = {
  get: db.prepare('SELECT score FROM daily_deal WHERE day = ? AND user_id = ?'),
  start: db.prepare('INSERT OR IGNORE INTO daily_deal (day, user_id, score, at) VALUES (?, ?, ?, ?)'),
  put: db.prepare('UPDATE daily_deal SET score = ?, at = ? WHERE day = ? AND user_id = ? AND score = ?'),
  top: db.prepare('SELECT d.score, u.login FROM daily_deal d JOIN users u ON u.id = d.user_id WHERE d.day = ? AND d.score > ? ORDER BY d.score DESC, d.at LIMIT 10'),
  count: db.prepare('SELECT COUNT(*) AS n FROM daily_deal WHERE day = ? AND score > ?'),
};
/** Зерно сдачи дня: одинаковое для всех игроков в этот день. */
export function dealSeed(day) {
  let h = 2166136261;
  for (const ch of 'deal:' + day) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}
export function seededRnd(seed) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
// Попытка засчитывается в момент сдачи (иначе можно подсмотреть карты и начать заново); пока раунд идёт — счёт IN_PROGRESS.
const IN_PROGRESS = -1e6;
/** null — сегодня не начинал; 'playing' — раунд идёт (продолжить можно из «Моих партий»); иначе — итоговые очки. */
export function dailyPlayed(userId, day) {
  const s = qd.get.get(day, userId)?.score;
  return s == null ? null : s === IN_PROGRESS ? 'playing' : s;
}
export const dailyStart = (userId, day) => qd.start.run(day, userId, IN_PROGRESS, Date.now()).changes > 0;
export function dailyRecord(userId, day, score) {
  qd.put.run(score, Date.now(), day, userId, IN_PROGRESS);
  const top = qd.top.all(day, IN_PROGRESS);
  const place = top.findIndex(r => r.score <= score) + 1 || qd.count.get(day, IN_PROGRESS).n;
  return { score, place, total: qd.count.get(day, IN_PROGRESS).n };
}
export const dailyBoard = day => ({ top: qd.top.all(day, IN_PROGRESS), players: qd.count.get(day, IN_PROGRESS).n });

// ---------- испытание недели: особые домашние правила, награда раз в неделю ----------
export const WEEKLY = [
  { title: 'Неделя без моста', desc: 'Мост закрыт: брать только из колоды', house: ['nobridge'] },
  { title: 'Высокий порог', desc: 'Открытие — от 50 очков', house: ['open50'] },
  { title: 'Тяжёлые джокеры', desc: 'Джокер на руке в конце раунда — минус 60', house: ['heavyjoker'] },
  { title: 'Щедрые закрытия', desc: 'За закрытие +100, но открытие от 50', house: ['bonus100', 'open50'] },
  { title: 'Открытый мост', desc: 'Мост можно брать до открытия, джокеры тяжёлые', house: ['freebridge', 'heavyjoker'] },
];
export const WEEKLY_PRIZE = 300;
/** Номер недели с понедельника (по Москве) — ключ испытания и награды. */
export function weekKey(day) {
  const d = new Date(day + 'T00:00:00Z');
  const monday = new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 864e5);
  return monday.toISOString().slice(0, 10);
}
export function weeklyOf(day) {
  const key = weekKey(day);
  const n = Math.round(new Date(key + 'T00:00:00Z').getTime() / (7 * 864e5));
  return { key, ...WEEKLY[((n % WEEKLY.length) + WEEKLY.length) % WEEKLY.length], prize: WEEKLY_PRIZE };
}
