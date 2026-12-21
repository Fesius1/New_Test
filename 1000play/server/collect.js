// Коллекции и развлечения: альбом золотых карт, карта путешествий, талисман, задача дня, праздники.
import crypto from 'node:crypto';
import { db, stats, unlocks } from './db.js';
import { ACHIEVEMENTS, moscow } from './achievements.js';
import * as E from './engine.js';
import { botStep, discardScores } from './bot/index.js';
import { bestMelds } from '../shared/analysis.js';

db.exec(`
CREATE TABLE IF NOT EXISTS album (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  card    TEXT NOT NULL,          -- S1 … C13, JB, JR
  count   INTEGER NOT NULL DEFAULT 1,
  first   INTEGER NOT NULL,
  PRIMARY KEY (user_id, card)
);
CREATE TABLE IF NOT EXISTS puzzle_answers (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day     TEXT NOT NULL,
  correct INTEGER NOT NULL,
  answer  TEXT NOT NULL,
  at      INTEGER NOT NULL,
  PRIMARY KEY (user_id, day)
);
`);
const BY_ID = new Map(ACHIEVEMENTS.map(a => [a.id, a]));
const give = (userId, id, out) => { if (unlocks.add(userId, 'ach:' + id)) out.push(BY_ID.get(id)); };

// ---------- альбом золотых карт ----------
export const ALBUM = [...['S', 'H', 'D', 'C'].flatMap(s => Array.from({ length: 13 }, (_, i) => s + (i + 1))), 'JB', 'JR'];
const qa = {
  add: db.prepare(`INSERT INTO album (user_id, card, count, first) VALUES (?, ?, 1, ?) ON CONFLICT(user_id, card) DO UPDATE SET count = count + 1`),
  mine: db.prepare('SELECT card, count FROM album WHERE user_id = ?'),
};
export const albumOf = userId => Object.fromEntries(qa.mine.all(userId).map(r => [r.card, r.count]));

/** После партии: 1 золотая карта (за победу — 2). Новые карты выпадают чаще, чем повторы. */
export function albumDrop(userId, won, rnd = Math.random) {
  const have = albumOf(userId);
  const got = [], unlocked = [];
  for (let k = 0; k < (won ? 2 : 1); k++) {
    const fresh = ALBUM.filter(c => !have[c]);
    const pool = fresh.length && rnd() < 0.7 ? fresh : ALBUM;
    const card = pool[Math.floor(rnd() * pool.length)];
    qa.add.run(userId, card, Date.now());
    have[card] = (have[card] || 0) + 1;
    got.push(card);
  }
  for (const s of ['S', 'H', 'D', 'C']) if (Array.from({ length: 13 }, (_, i) => s + (i + 1)).every(c => have[c])) give(userId, 'album_suit', unlocked);
  if (ALBUM.every(c => have[c])) give(userId, 'album_full', unlocked);
  return { got, unlocked };
}

// ---------- карта путешествий: остановки = страны региональных рубашек ----------
export const ROUTE = [
  { region: 'RU', city: 'Москва', games: 1 }, { region: 'BY', city: 'Минск', games: 4 }, { region: 'GE', city: 'Тбилиси', games: 8 },
  { region: 'AM', city: 'Ереван', games: 13 }, { region: 'TR', city: 'Стамбул', games: 19 }, { region: 'AE', city: 'Дубай', games: 26 },
  { region: 'UZ', city: 'Самарканд', games: 34 }, { region: 'KZ', city: 'Астана', games: 43 }, { region: 'CN', city: 'Пекин', games: 53 },
  { region: 'TH', city: 'Бангкок', games: 64 }, { region: '*', city: 'Вокруг света', games: 80 },
];
export function travelOf(userId) {
  const games = stats.get(userId)?.games || 0;
  const reached = ROUTE.filter(s => games >= s.games).length;
  const next = ROUTE[reached] || null;
  return { games, reached, stops: ROUTE.map((s, i) => ({ ...s, done: i < reached })), next: next && { ...next, left: next.games - games } };
}
/** После партии: новые остановки открывают рубашку страны. Возвращает [{ text }] и достижения. */
export function travelCheck(userId) {
  const t = travelOf(userId);
  const notes = [], unlocked = [];
  for (const s of t.stops.filter(x => x.done)) {
    if (unlocks.add(userId, 'region:' + s.region)) notes.push(`Путешествие: остановка «${s.city}» — открыта рубашка этой страны.`);
  }
  if (t.reached === ROUTE.length) give(userId, 'travel_end', unlocked);
  return { notes, unlocked };
}

// ---------- талисман ----------
export const MASCOT_STAGES = [
  { id: 'baby', name: 'Малыш', games: 0 }, { id: 'teen', name: 'Подросток', games: 10 },
  { id: 'adult', name: 'Взрослый', games: 50 }, { id: 'legend', name: 'Легенда', games: 200 },
];
export const MASCOTS = ['fox', 'bear', 'cat', 'owl', 'panda', 'hedgehog'];
export function mascotOf(user) {
  let s = {};
  try { s = JSON.parse(user.settings || '{}'); } catch { /* пусто */ }
  if (!MASCOTS.includes(s.mascot)) return null;
  const games = stats.get(user.id)?.games || 0;
  const stage = [...MASCOT_STAGES].reverse().find(x => games >= x.games);
  const next = MASCOT_STAGES[MASCOT_STAGES.indexOf(stage) + 1] || null;
  return { id: s.mascot, stage: stage.id, stageName: stage.name, games, next: next && { name: next.name, left: next.games - games } };
}
/** После партии: талисман подрос? */
export function mascotCheck(user, gamesBefore) {
  const m = mascotOf(user);
  if (!m) return { notes: [], unlocked: [] };
  const was = [...MASCOT_STAGES].reverse().find(x => gamesBefore >= x.games);
  const unlocked = [];
  if (m.stage === 'legend') give(user.id, 'mascot_legend', unlocked);
  return { notes: was.id !== m.stage ? [`Ваш талисман подрос: теперь он «${m.stageName}»!`] : [], unlocked };
}

// ---------- задача дня: «что сбросить?» ----------
function mulberry32(seed) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const puzzles = new Map(); // день → задача (кэш)

/** Задача дня: позиция из партии двух Мастеров, ход игрока после взятия карты. Ответ — лучший сброс по оценке Гроссмейстера. */
export function puzzleFor(day = moscow().day) {
  if (puzzles.has(day)) return puzzles.get(day);
  const seed = crypto.createHash('sha1').update('puzzle:' + day).digest().readUInt32LE(0);
  for (let attempt = 0; attempt < 20; attempt++) {
    const rnd = mulberry32(seed + attempt * 7919);
    const g = E.newGame([{ id: 'a', name: 'Вы', bot: true, level: 4 }, { id: 'b', name: 'Соперник', bot: true, level: 4 }], { rnd });
    E.startRound(g, rnd);
    const stopAt = 6 + Math.floor(rnd() * 14);
    let turns = 0, steps = 0;
    while (!g.state.roundOver && steps++ < 5000) {
      const st = g.state;
      if (st.turn === 0 && st.phase === 'play' && ++turns >= stopAt) {
        // Сначала бот выкладывает всё, что хочет, — задача только про сброс.
        const best = bestMelds(st.hands[0]);
        if (st.opened[0] && best.melds.length && best.melds.reduce((a, m) => a + m.cards.length, 0) < st.hands[0].length) {
          try { E.meld(g, 'a', best.melds.map(m => ({ type: m.type, cards: m.cards.map(c => c.id) }))); } catch { /* пусть так */ }
        }
        if (st.hands[0].length < 5) break;
        const scored = discardScores(g, 0);
        if (scored.length < 3 || scored[0].s - scored[1].s < 0.5) break; // нужна позиция с понятным лучшим ходом
        const top = scored[0].s;
        const p = {
          day, hand: st.hands[0], opened: st.opened[0], bridgeTop: st.bridge[st.bridge.length - 1] || null,
          melds: st.melds.map(m => ({ owner: m.owner === 0 ? 'вы' : 'соперник', type: m.type, cards: m.slots.map(s => s.card), closed: !!m.closed })),
          scores: g.players.map(x => x.total), opponentCards: st.hands[1].length, deck: st.deck.length,
          best: scored.filter(x => top - x.s < 0.25).map(x => x.card.id),
          ranking: scored.map(x => x.card.id),
        };
        puzzles.set(day, p);
        if (puzzles.size > 10) puzzles.delete(puzzles.keys().next().value);
        return p;
      }
      botStep(g, st.turn, rnd, rnd);
    }
  }
  return null;
}

const qp = {
  get: db.prepare('SELECT * FROM puzzle_answers WHERE user_id = ? AND day = ?'),
  put: db.prepare('INSERT INTO puzzle_answers (user_id, day, correct, answer, at) VALUES (?, ?, ?, ?, ?)'),
  solved: db.prepare('SELECT COUNT(*) n FROM puzzle_answers WHERE user_id = ? AND correct = 1'),
  days: db.prepare('SELECT day, correct FROM puzzle_answers WHERE user_id = ? ORDER BY day DESC LIMIT 60'),
};
const shiftDay = (day, d) => { const t = new Date(day + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + d); return t.toISOString().slice(0, 10); };
function streakOf(userId, day) {
  const map = new Map(qp.days.all(userId).map(r => [r.day, r.correct]));
  let n = 0;
  for (let d = map.has(day) ? day : shiftDay(day, -1); map.get(d) === 1; d = shiftDay(d, -1)) n++;
  return n;
}
/** Задача для игрока: без ответа, пока он не ответил. */
export function puzzleView(userId, day = moscow().day) {
  const p = puzzleFor(day);
  if (!p) return null;
  const a = qp.get.get(userId, day);
  const { best, ranking, ...pub } = p;
  return { ...pub, answered: a ? { correct: !!a.correct, answer: a.answer, best, place: ranking.indexOf(a.answer) + 1 } : null, solved: qp.solved.get(userId).n, streak: streakOf(userId, day) };
}
export function answerPuzzle(userId, cardId, day = moscow().day) {
  const p = puzzleFor(day);
  if (!p) throw new Error('Задачи на сегодня нет');
  if (qp.get.get(userId, day)) return { ...puzzleView(userId, day), unlocked: [] };
  if (!p.hand.some(c => c.id === cardId)) throw new Error('Такой карты в задаче нет');
  const correct = p.best.includes(cardId);
  qp.put.run(userId, day, correct ? 1 : 0, cardId, Date.now());
  const unlocked = [];
  if (qp.solved.get(userId).n >= 10) give(userId, 'puzzle_10', unlocked);
  if (streakOf(userId, day) >= 7) give(userId, 'puzzle_week', unlocked);
  return { ...puzzleView(userId, day), unlocked };
}

// ---------- праздники ----------
/** Праздник сегодня (по Москве) или null. День рождения игры — 20 декабря. */
export function eventToday(date = new Date()) {
  const { month, date: d } = moscow(date);
  if ((month === 12 && d >= 25) || (month === 1 && d <= 10)) return { id: 'newyear', name: 'Новогодние каникулы', text: 'Снег за окном, мандарины на столе. Сыграйте партию — достижение «Новогодняя партия».', achievement: 'event_newyear', snow: true };
  if (month === 3 && d === 8) return { id: 'march8', name: '8 Марта', text: 'С праздником! Партия сегодня — достижение «Весенний букет».', achievement: 'event_march8' };
  if (month === 12 && d >= 20 && d <= 21) return { id: 'bday', name: 'День рождения «Тысячи Благого»', text: 'Игре исполняется год (или почти)! Партия сегодня — достижение «С днём рождения, Тысяча!».', achievement: 'event_bday' };
  return null;
}
export function eventCheck(userId) {
  const e = eventToday();
  const unlocked = [];
  if (e) give(userId, e.achievement, unlocked);
  return unlocked;
}
