// Анализ руки для ботов: поиск лучшего набора комбинаций, потенциал оставшихся карт, видимые карты.
// Всё считается напрямую (без validateMeld в горячем цикле) — это вызывается сотни раз за ход.
import { cyc, rankValue, handPenalty, SUITS } from './rules.js';

export const cardKey = c => c.suit + c.rank;

/** Сколько экземпляров каждой карты (масть+номинал) уже видно боту: его рука, стол, мост. */
export function visibleCounts(st, seat) {
  const seen = new Map();
  const add = c => { if (!c.joker) seen.set(cardKey(c), (seen.get(cardKey(c)) || 0) + 1); };
  st.hands[seat].forEach(add);
  st.bridge.forEach(add);
  for (const m of st.melds) for (const s of m.slots) add(s.card);
  return seen;
}

/** Сколько экземпляров карты ещё может прийти (в колоде всего по 2). */
export const unseen = (seen, suit, rank) => (seen ? 2 - (seen.get(suit + rank) || 0) : 1);

const setValue = (rank, n) => n * rankValue(rank, rank === 1);
const runValue = (start, n) => {
  let v = 0;
  for (let i = 0; i < n; i++) v += rankValue(cyc(start + i));
  return v;
};

/**
 * Кандидаты в комбинации. Возвращает [{ type, cards (в порядке выкладки), value, jokers }].
 * maxJokers — сколько джокеров из руки можно задействовать.
 */
export function candidates(hand, maxJokers = 4) {
  const nat = hand.filter(c => !c.joker);
  const jokers = hand.filter(c => c.joker).slice(0, maxJokers);
  const out = [];

  // Сеты: по одному экземпляру каждой масти.
  const byRank = new Map();
  for (const c of nat) {
    let m = byRank.get(c.rank);
    if (!m) byRank.set(c.rank, (m = new Map()));
    if (!m.has(c.suit)) m.set(c.suit, c);
  }
  for (const [rank, suits] of byRank) {
    const list = [...suits.values()];
    if (list.length >= 3) {
      out.push({ type: 'set', cards: list, value: setValue(rank, list.length), jokers: 0 });
      if (list.length === 4) for (let skip = 0; skip < 4; skip++) {
        out.push({ type: 'set', cards: list.filter((_, i) => i !== skip), value: setValue(rank, 3), jokers: 0 });
      }
    } else if (list.length === 2 && jokers.length >= 1) {
      out.push({ type: 'set', cards: [...list, jokers[0]], value: setValue(rank, 3), jokers: 1 });
    }
  }

  // Последовательности: серии одной масти по кругу.
  for (const suit of SUITS) {
    const byR = new Map();
    for (const c of nat) if (c.suit === suit && !byR.has(c.rank)) byR.set(c.rank, c);
    if (byR.size < 2) continue;
    const ranks = [...byR.keys()];
    const full = byR.size === 13;
    const starts = full ? [2] : ranks.filter(r => !byR.has(cyc(r - 1)));
    const runs = starts.map(s => {
      const run = [];
      for (let r = s; byR.has(r) && run.length < 13; r = cyc(r + 1)) run.push(byR.get(r));
      return run;
    });
    for (const run of runs) {
      const L = run.length;
      for (let a = 0; a < L; a++) {
        for (let b = a + 3; b <= L; b++) {
          const part = run.slice(a, b);
          out.push({ type: 'seq', cards: part, value: runValue(part[0].rank, part.length), jokers: 0 });
        }
      }
      if (jokers.length && L === 2) {
        out.push({ type: 'seq', cards: [...run, jokers[0]], value: runValue(run[0].rank, 3), jokers: 1 });
        out.push({ type: 'seq', cards: [jokers[0], ...run], value: runValue(cyc(run[0].rank - 1), 3), jokers: 1 });
      }
    }
    // Дыра в одну карту между двумя сериями закрывается джокером.
    if (jokers.length) {
      for (const run of runs) {
        const next = runs.find(r => r[0].rank === cyc(run[run.length - 1].rank + 2));
        if (!next || next === run) continue;
        const cards = [...run, jokers[0], ...next];
        if (cards.length >= 3 && cards.length <= 13) out.push({ type: 'seq', cards, value: runValue(run[0].rank, cards.length), jokers: 1 });
      }
    }
  }
  for (const c of out) c.score = c.value + c.cards.reduce((a, x) => a + (x.joker ? 0 : handPenalty(x)), 0);
  return out;
}

/**
 * Лучший набор непересекающихся комбинаций (перебор с отсечением).
 * Цель — очки на столе плюс снятый с руки штраф.
 */
export function bestMelds(hand, { maxJokers = 4, nodeLimit = 4000 } = {}) {
  const cands = candidates(hand, maxJokers).sort((a, b) => b.score - a.score);
  const ids = cands.map(c => c.cards.map(x => x.id));
  const suffix = new Array(cands.length + 1).fill(0);
  for (let i = cands.length - 1; i >= 0; i--) suffix[i] = suffix[i + 1] + cands[i].score;

  let best = { score: 0, picks: [] };
  const used = new Set();
  const picks = [];
  let nodes = 0;
  const dfs = (i, score, jokersLeft) => {
    if (score > best.score) best = { score, picks: [...picks] };
    if (i >= cands.length || ++nodes > nodeLimit) return;
    if (score + suffix[i] <= best.score) return;
    const c = cands[i];
    if (c.jokers <= jokersLeft && ids[i].every(id => !used.has(id))) {
      ids[i].forEach(id => used.add(id));
      picks.push(c);
      dfs(i + 1, score + c.score, jokersLeft - c.jokers);
      picks.pop();
      ids[i].forEach(id => used.delete(id));
    }
    dfs(i + 1, score, jokersLeft);
  };
  dfs(0, 0, hand.filter(c => c.joker).length);

  const usedIds = new Set(best.picks.flatMap(c => c.cards.map(x => x.id)));
  return {
    melds: best.picks,
    value: best.picks.reduce((a, c) => a + c.value, 0),
    used: usedIds,
    rest: hand.filter(c => !usedIds.has(c.id)),
  };
}

/**
 * Потенциал оставшихся карт: пары, соседи и «дыры», которые могут дособраться.
 * seen — видимые карты (для подсчёта шансов), w — веса.
 */
export function potential(rest, seen, w) {
  let p = 0;
  const nat = rest.filter(c => !c.joker);
  for (let i = 0; i < nat.length; i++) {
    for (let j = i + 1; j < nat.length; j++) {
      const a = nat[i];
      const b = nat[j];
      if (a.rank === b.rank && a.suit !== b.suit) {
        let u = 0;
        for (const s of SUITS) if (s !== a.suit && s !== b.suit) u += unseen(seen, s, a.rank);
        p += w.pair * Math.min(u, 4) / 4;
      } else if (a.suit === b.suit && a.rank !== b.rank) {
        const d = (b.rank - a.rank + 13) % 13;
        const lo = d <= 6 ? a : b;
        const dist = Math.min(d, 13 - d);
        if (dist === 1) {
          const u = unseen(seen, a.suit, cyc(lo.rank - 1)) + unseen(seen, a.suit, cyc(lo.rank + 2));
          p += w.run * Math.min(u, 4) / 4;
        } else if (dist === 2) {
          p += w.gap * unseen(seen, a.suit, cyc(lo.rank + 1)) / 2;
        }
      }
    }
  }
  return p + w.joker * rest.filter(c => c.joker).length;
}

/** Можно ли подложить карту к любой выкладке на столе (без джокеров — им нужен план). */
export function fitsTable(card, melds) {
  if (card.joker) return melds.length > 0;
  for (const m of melds) {
    if (m.type === 'set') {
      if (m.slots.length < 4 && m.slots[0].as === card.rank && !m.slots.some(s => !s.card.joker && s.card.suit === card.suit)) return true;
    } else {
      const suit = m.slots.find(s => !s.card.joker).card.suit;
      if (suit !== card.suit || m.slots.length >= 30) continue;
      if (card.rank === cyc(m.slots[m.slots.length - 1].as + 1) || card.rank === cyc(m.slots[0].as - 1)) return true;
    }
  }
  return false;
}
