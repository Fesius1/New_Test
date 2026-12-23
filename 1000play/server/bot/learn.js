// «Создатель Fesius» учится на партиях автора игры.
// Каждый сброс автора запоминается вместе с позицией (только то, что видел он сам: своя рука, стол, мост,
// что соперники брали из моста). Каждые 10 его партий бот заново подбирает веса оценки сброса так, чтобы
// чаще всего выбирать ту же карту, что и автор; жадность к мосту и любовь к кантраме — по его статистике.
// Подбор идёт кусочками в фоне и не мешает идущим партиям.
import { db, stats } from '../db.js';
import { discardScores, BASE_WEIGHTS } from './index.js';
import { STYLES, setLearnedStyle, shadowStyle } from './personas.js';

db.exec(`CREATE TABLE IF NOT EXISTS creator_moves (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, data TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS bot_styles (persona TEXT PRIMARY KEY, data TEXT NOT NULL)`);
const q = {
  add: db.prepare('INSERT INTO creator_moves (at, data) VALUES (?, ?)'),
  trim: db.prepare('DELETE FROM creator_moves WHERE id <= (SELECT id FROM creator_moves ORDER BY id DESC LIMIT 1 OFFSET ?)'),
  recent: db.prepare('SELECT data FROM creator_moves ORDER BY id DESC LIMIT ?'),
  count: db.prepare('SELECT COUNT(*) n FROM creator_moves'),
  get: db.prepare('SELECT data FROM bot_styles WHERE persona = ?'),
  put: db.prepare('INSERT INTO bot_styles (persona, data) VALUES (?, ?) ON CONFLICT(persona) DO UPDATE SET data = excluded.data'),
};
const KEEP = 1500;          // сколько последних сбросов автора хранить
const SAMPLE = 250;         // на скольких из них подбирать веса
const EVERY = 10;           // переобучение каждые 10 партий
const PARAMS = ['meld', 'pair', 'run', 'gap', 'risk', 'danger', 'joker'];

const load = () => { try { return JSON.parse(q.get.get('creator')?.data || 'null'); } catch { return null; } };
let state = load() || { games: 0, w: null, agree: null, moves: 0, at: null };
if (state.w) setLearnedStyle('creator', { w: state.w, note: state.note });

/** Сброс автора: позиция глазами автора (чужие руки — только их размер). */
export function recordMove(g, seat, cardId) {
  try {
    const st = g.state;
    if (!st || st.phase !== 'play') return;
    const slim = {
      players: g.players.map(p => ({ out: !!p.out })),
      state: {
        phase: 'play', bridge: st.bridge, melds: st.melds, opened: st.opened, fromBridge: st.fromBridge,
        hands: st.hands.map((h, i) => (i === seat ? h : h.map(() => ({ hidden: true })))),
      },
      seat, cardId,
    };
    q.add.run(Date.now(), JSON.stringify(slim));
    if (Math.random() < 0.05) q.trim.run(KEEP);
  } catch (e) { console.error('[learn] запись хода:', e.message); }
}

/** Доля позиций, где лучший по весам w сброс совпал с картой автора. Считается кусочками, чтобы не держать сервер. */
async function agreement(moves, w) {
  let hit = 0;
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    const scores = discardScores(m, m.seat, w);
    if (scores[0]?.card.id === m.cardId) hit++;
    if (i % 5 === 4) await new Promise(r => setImmediate(r));
  }
  return hit / Math.max(1, moves.length);
}

let busy = false;
/** Подбор весов: по очереди пробуем каждый вес меньше/больше и оставляем то, что ближе к игре автора. */
export async function retrain(userId) {
  if (busy) return null;
  busy = true;
  try {
    const moves = q.recent.all(SAMPLE).map(r => JSON.parse(r.data));
    if (moves.length < 40) return null; // мало данных — рано
    let w = { ...(state.w || STYLES.creator?.w || {}) };
    let best = await agreement(moves, w);
    const start = best;
    for (const factor of [1.5, 1.2]) {
      for (const k of PARAMS) {
        const cur = w[k] ?? BASE_WEIGHTS[k];
        for (const f of [factor, 1 / factor]) {
          const trial = { ...w, [k]: +(cur * f).toFixed(3) };
          const a = await agreement(moves, trial);
          if (a > best + 0.004) { best = a; w = trial; break; }
        }
      }
    }
    // Мост и кантраме — по статистике автора (как у «тени»).
    const sh = shadowStyle(stats.get(userId) || {});
    w = { ...w, bridgeCard: sh.w.bridgeCard, holdKantrame: sh.w.holdKantrame };
    const note = `учится на партиях автора: совпадает с его сбросом в ${Math.round(best * 100)} % позиций (было ${Math.round(start * 100)} %), ${sh.note}`;
    state = { ...state, w, agree: +best.toFixed(3), moves: moves.length, at: Date.now(), note };
    q.put.run('creator', JSON.stringify(state));
    setLearnedStyle('creator', { w, note });
    return state;
  } catch (e) { console.error('[learn] обучение:', e.message); return null; }
  finally { busy = false; }
}

/** Автор доиграл партию: каждые 10 партий — переобучение в фоне. */
export function noteGame(userId) {
  state = { ...state, games: (state.games || 0) + 1 };
  q.put.run('creator', JSON.stringify(state));
  if (state.games % EVERY === 0) setTimeout(() => retrain(userId), 2000).unref?.();
}

export const learnInfo = () => ({ games: state.games || 0, agree: state.agree, moves: q.count.get().n, at: state.at, nextIn: EVERY - ((state.games || 0) % EVERY) });
