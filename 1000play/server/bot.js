// Бот: простой, но честный — играет только через те же функции движка, что и люди.
import * as E from './engine.js';
import { arrangements, planExtension, canSwapJoker, OPEN_MIN, rankValue, cyc } from '../shared/rules.js';

/** Поиск непересекающихся комбинаций в руке (жадно, по убыванию очков). */
export function findMelds(hand, { useJokers = 0 } = {}) {
  const nat = hand.filter(c => !c.joker);
  const jokers = hand.filter(c => c.joker).slice(0, useJokers);
  const cands = [];

  // Сеты: по достоинству, разные масти.
  const byRank = new Map();
  for (const c of nat) byRank.set(c.rank, [...(byRank.get(c.rank) || []), c]);
  for (const list of byRank.values()) {
    const uniq = [...new Map(list.map(c => [c.suit, c])).values()].slice(0, 4);
    if (uniq.length >= 3) cands.push({ type: 'set', cards: uniq });
    else if (uniq.length === 2 && jokers.length) cands.push({ type: 'set', cards: [...uniq, jokers[0]], joker: 1 });
  }
  // Последовательности: по масти, максимальные серии с переходом через туза.
  for (const suit of ['S', 'H', 'D', 'C']) {
    const bySuitRank = new Map();
    for (const c of nat) if (c.suit === suit && !bySuitRank.has(c.rank)) bySuitRank.set(c.rank, c);
    if (bySuitRank.size < 2) continue;
    const ranks = [...bySuitRank.keys()];
    // Старт серии — карта, у которой нет предыдущей (по кругу).
    const starts = ranks.filter(r => !bySuitRank.has(cyc(r - 1)));
    for (const s of starts.length ? starts : [1]) {
      const run = [];
      for (let r = s; bySuitRank.has(r) && run.length < 13; r = cyc(r + 1)) run.push(bySuitRank.get(r));
      if (run.length >= 3) cands.push({ type: 'seq', cards: run });
      else if (run.length === 2 && jokers.length) cands.push({ type: 'seq', cards: [...run, jokers[0]], joker: 1 });
      // Дыра в одну карту, закрываемая джокером.
      const gapNext = cyc(run[run.length - 1].rank + 2);
      if (jokers.length && bySuitRank.has(gapNext)) {
        const tail = [];
        for (let r = gapNext; bySuitRank.has(r) && tail.length < 12; r = cyc(r + 1)) tail.push(bySuitRank.get(r));
        cands.push({ type: 'seq', cards: [...run, jokers[0], ...tail], joker: 1 });
      }
    }
  }

  const scored = cands
    .map(c => {
      const arr = arrangements(c.cards).find(a => a.type === c.type);
      return arr && { ...arr, joker: c.joker || 0 };
    })
    .filter(Boolean)
    .sort((a, b) => b.value - a.value);

  const used = new Set();
  let jokersLeft = jokers.length;
  const chosen = [];
  for (const m of scored) {
    if (m.cards.some(c => used.has(c.id))) continue;
    if (m.joker > jokersLeft) continue;
    m.cards.forEach(c => used.add(c.id));
    jokersLeft -= m.joker;
    chosen.push(m);
  }
  return chosen;
}

function usefulness(card, hand) {
  if (card.joker) return 1000;
  let u = 0;
  for (const o of hand) {
    if (o === card || o.joker) continue;
    if (o.rank === card.rank && o.suit !== card.suit) u += 3;
    if (o.suit === card.suit) {
      const d = Math.min((o.rank - card.rank + 13) % 13, (card.rank - o.rank + 13) % 13);
      if (d === 1) u += 3; else if (d === 2) u += 1;
    }
  }
  return u * 20 - rankValue(card.rank);
}

function chooseDiscard(hand) {
  return [...hand].sort((a, b) => usefulness(a, hand) - usefulness(b, hand))[0];
}

/** Один шаг бота: добор либо розыгрыш с обязательным сбросом. */
export function botStep(game, seat) {
  const st = game.state;
  const p = game.players[seat];
  const hand = st.hands[seat];
  if (st.phase === 'draw') {
    const top = st.bridge[st.bridge.length - 1];
    if (st.opened[seat] && top) {
      const withTop = findMelds([...hand, top]);
      if (withTop.some(m => m.cards.includes(top))) return E.takeBridge(game, p.id, st.bridge.length - 1);
    }
    return E.drawDeck(game, p.id);
  }

  // Открытие / новые комбинации.
  const keepOne = melds => melds.reduce((a, m) => a + m.cards.length, 0) < hand.length;
  let melds = findMelds(hand);
  const total = melds.reduce((a, m) => a + m.value, 0);
  if (!st.opened[seat] && total < OPEN_MIN) {
    melds = findMelds(hand, { useJokers: 2 });
    if (melds.reduce((a, m) => a + m.value, 0) < OPEN_MIN) melds = [];
  }
  while (melds.length && !keepOne(melds)) melds.pop();
  if (melds.length && (st.opened[seat] || melds.reduce((a, m) => a + m.value, 0) >= OPEN_MIN)) {
    E.meld(game, p.id, melds.map(m => ({ type: m.type, cards: m.cards.map(c => c.id) })));
  }

  if (st.opened[seat]) {
    // Забрать джокеров, если есть подходящая карта.
    for (const m of st.melds) {
      for (const s of m.slots) {
        if (!s.card.joker) continue;
        const card = hand.find(c => canSwapJoker(m, s.card.id, c).ok);
        if (card) E.swapJoker(game, p.id, m.id, s.card.id, card.id);
      }
    }
    // Дополнить выкладки по одной карте.
    let progress = true;
    while (progress && hand.length > 1) {
      progress = false;
      for (const card of [...hand]) {
        if (card.joker && hand.length > 2) continue;
        if (hand.length <= 1) break;
        for (const m of st.melds) {
          const plan = planExtension(m, [card]);
          if (!plan.ok) continue;
          try {
            E.addToMeld(game, p.id, m.id, { low: plan.low.map(c => c.id), high: plan.high.map(c => c.id) });
            progress = true;
            break;
          } catch (e) { if (!(e instanceof E.GameError)) throw e; }
        }
      }
    }
  }
  return E.discard(game, p.id, chooseDiscard(hand).id);
}
