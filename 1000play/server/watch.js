// Зрители: шансы игроков на победу, ставки фишками (без денег) и реакции за столом.
import { db, unlocks } from './db.js';
import { rankValue, handPenalty } from '../shared/rules.js';

{
  const cols = new Set(db.prepare('PRAGMA table_info(users)').all().map(c => c.name));
  if (!cols.has('chips')) db.exec('ALTER TABLE users ADD COLUMN chips INTEGER NOT NULL DEFAULT 1000');
}
const q = {
  chips: db.prepare('SELECT chips FROM users WHERE id = ?'),
  add: db.prepare('UPDATE users SET chips = chips + ? WHERE id = ?'),
};
export const chipsOf = userId => q.chips.get(userId)?.chips ?? 0;
export const addChips = (userId, n) => q.add.run(n, userId);
export const MIN_CHIPS = 100; // если фишки кончились, перед ставкой возвращаем до сотни — чтобы зритель всегда мог играть

/**
 * Шансы на победу в партии (оценка, не расчёт): очки + выкладки этого раунда − половина штрафа за руку,
 * сколько осталось до цели, и мягкое сравнение игроков между собой.
 */
export function chances(game) {
  const st = game.state;
  const target = game.target || 1000;
  const live = game.players.map((p, i) => !p.out);
  const proj = game.players.map((p, i) => {
    if (!live[i]) return null;
    let v = p.total;
    if (st && !st.roundOver) {
      for (const m of st.melds) for (const s of m.slots) if (s.by === i) v += rankValue(s.as, m.type === 'set' && m.slots[0].as === 1);
      v -= 0.5 * st.hands[i].reduce((a, c) => a + handPenalty(c), 0);
      if (st.opened[i]) v += 20;
    }
    return v;
  });
  if (game.finished) return game.players.map((p, i) => (game.winners.includes(i) ? 1 / game.winners.length : 0));
  const w = proj.map(v => (v == null ? 0 : Math.exp(-Math.max(0, target - v) / (target * 0.18))));
  const sum = w.reduce((a, b) => a + b, 0) || 1;
  return w.map(x => Math.round((x / sum) * 1000) / 1000);
}

export class BetError extends Error {}
const fail = m => { throw new BetError(m); };

/** Ставка зрителя на победителя партии; коэффициент фиксируется в момент ставки. */
export function placeBet(room, user, seat, stake) {
  const g = room.game;
  if (!g || g.finished) fail('Ставки принимаются, пока партия идёт');
  if (g.players.some(p => p.id === `u:${user.id}`)) fail('Игроки за столом не ставят на свою партию');
  if (!Number.isInteger(seat) || !g.players[seat] || g.players[seat].out) fail('Нет такого игрока');
  stake = Math.floor(Number(stake));
  if (!(stake >= 10)) fail('Ставка — от 10 фишек');
  room.bets ||= [];
  if (room.bets.some(b => b.userId === user.id)) fail('Вы уже поставили в этой партии');
  if (chipsOf(user.id) < MIN_CHIPS) q.add.run(MIN_CHIPS - chipsOf(user.id), user.id);
  if (stake > chipsOf(user.id)) fail(`У вас ${chipsOf(user.id)} фишек`);
  const p = chances(g)[seat];
  const odds = Math.min(20, Math.max(1.1, Math.round((0.95 / Math.max(p, 0.01)) * 10) / 10));
  q.add.run(-stake, user.id);
  const bet = { userId: user.id, login: user.login, seat, name: g.players[seat].name, stake, odds };
  room.bets.push(bet);
  return { bet, chips: chipsOf(user.id) };
}

/** Расчёт ставок по итогу партии. Возвращает [{ userId, text, won }]. */
export function settleBets(room) {
  const g = room.game;
  const out = [];
  for (const b of room.bets || []) {
    const win = g.winners.includes(b.seat);
    const pay = win ? Math.round((b.stake * b.odds) / g.winners.length) : 0;
    if (pay) q.add.run(pay, b.userId);
    out.push({ userId: b.userId, won: win, text: win ? `Ставка сыграла: ${b.name} победил, +${pay} фишек (коэф. ${b.odds}).` : `Ставка на ${b.name} не сыграла (−${b.stake} фишек).`, pay });
  }
  room.bets = [];
  return out;
}

/** Стол закрыли до конца партии — ставки возвращаются. */
export function refundBets(room) {
  for (const b of room.bets || []) q.add.run(b.stake, b.userId);
  room.bets = [];
}

// ---------- реакции ----------
export const REACTIONS = [
  { id: 'like', e: '👍' }, { id: 'laugh', e: '😂' }, { id: 'wow', e: '😮' }, { id: 'angry', e: '😤' },
  { id: 'party', e: '🎉' }, { id: 'think', e: '🤔' }, { id: 'clap', e: '👏' }, { id: 'fire', e: '🔥' },
  { id: 'joker', e: '🃏', achievement: 'first_joker' }, { id: 'crown', e: '👑', achievement: 'wins_10' }, { id: 'dragon', e: '🐉', achievement: 'bridge_dragon' },
];
export function reactionFor(userId, id) {
  const r = REACTIONS.find(x => x.id === id);
  if (!r) return null;
  if (r.achievement && !unlocks.list(userId).some(u => u.item === 'ach:' + r.achievement)) return null;
  return r;
}
export const reactionsOf = userId => {
  const has = new Set(unlocks.list(userId).map(u => u.item));
  return REACTIONS.map(r => ({ ...r, unlocked: !r.achievement || has.has('ach:' + r.achievement) }));
};
