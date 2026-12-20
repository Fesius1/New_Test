'use strict';
// Игровой движок «Тысяча Благого». Чистая логика без сети: сервер — единственный источник истины.

const SUITS = ['S', 'H', 'D', 'C']; // ♠ ♥ ♦ ♣
const RANK_NAMES = { 1: 'A', 11: 'J', 12: 'Q', 13: 'K' };
const OPEN_MIN = 30;
const TARGET = 1000;
const MAX_JOKERS_IN_MELD = 2;

function rankName(r) { return RANK_NAMES[r] || String(r); }

function makeDeck(jokers = 4) {
  const deck = [];
  for (let d = 0; d < 2; d++) {
    for (const s of SUITS) {
      for (let r = 1; r <= 13; r++) deck.push({ id: `${d}${s}${r}`, suit: s, rank: r, joker: false });
    }
  }
  for (let j = 0; j < jokers; j++) deck.push({ id: `J${j}`, suit: null, rank: 0, joker: true });
  return deck;
}

function shuffle(arr, rnd = Math.random) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// Стоимость карты номинала r на столе; aceSet — туз в сете тузов.
function rankValue(r, aceSet = false) {
  if (r === 1) return aceSet ? 25 : 10;
  if (r >= 2 && r <= 9) return 5;
  return 10;
}

// Штраф за карту на руках в конце раунда.
function handValue(card) {
  return card.joker ? 30 : rankValue(card.rank, false);
}

/**
 * Разбор комбинации. Возвращает { ok, type, slots:[{card, as}], value } или { ok:false, error }.
 * slots упорядочены (для последовательности — по возрастанию по кругу), as — номинал, который изображает карта.
 */
function analyzeMeld(cards) {
  if (!Array.isArray(cards) || cards.length < 3) return { ok: false, error: 'Комбинация — минимум 3 карты' };
  const jokers = cards.filter(c => c.joker);
  const nat = cards.filter(c => !c.joker);
  if (jokers.length > MAX_JOKERS_IN_MELD) return { ok: false, error: 'В одной выкладке не больше двух джокеров' };
  if (nat.length === 0) return { ok: false, error: 'Нужна хотя бы одна обычная карта' };

  const set = analyzeSet(nat, jokers);
  if (set.ok) return set;
  const seq = analyzeSequence(nat, jokers);
  if (seq.ok) return seq;
  const sameRank = nat.every(c => c.rank === nat[0].rank);
  return { ok: false, error: (sameRank ? set.why : seq.why) || 'Это не сет и не последовательность' };
}

function analyzeSet(nat, jokers) {
  const r = nat[0].rank;
  if (!nat.every(c => c.rank === r)) return { ok: false };
  const suits = new Set(nat.map(c => c.suit));
  if (suits.size !== nat.length) return { ok: false, why: 'В сете масти не должны повторяться' };
  if (nat.length + jokers.length > 4) return { ok: false, why: 'В сете максимум четыре карты (четыре масти)' };
  const aceSet = r === 1;
  const slots = [...nat, ...jokers].map(card => ({ card, as: r }));
  return { ok: true, type: 'set', rank: r, slots, value: slots.length * rankValue(r, aceSet) };
}

function analyzeSequence(nat, jokers) {
  const suit = nat[0].suit;
  if (!nat.every(c => c.suit === suit)) return { ok: false, why: 'В последовательности все карты одной масти' };
  const ranks = nat.map(c => c.rank);
  if (new Set(ranks).size !== ranks.length) return { ok: false, why: 'В последовательности номиналы не повторяются' };
  const L = nat.length + jokers.length;
  if (L > 13) return { ok: false, why: 'Последовательность не длиннее 13 карт' };
  // Круг A(1)..K(13) с переходом через туза: ищем начало окна длины L, покрывающего все карты.
  // Предпочитаем окно, где первый слот — обычная карта (джокеры уходят «вверх»).
  let best = null;
  for (let s = 1; s <= 13; s++) {
    const pos = r => ((r - s + 13) % 13);
    if (ranks.every(r => pos(r) < L)) {
      const score = ranks.includes(s) ? 0 : 1;
      if (!best || score < best.score) best = { s, score };
    }
  }
  if (!best) return { ok: false, why: 'Карты не идут подряд' };
  const slots = [];
  const jq = [...jokers];
  for (let i = 0; i < L; i++) {
    const r = ((best.s - 1 + i) % 13) + 1;
    const c = nat.find(x => x.rank === r);
    slots.push({ card: c || jq.shift(), as: r });
  }
  const value = slots.reduce((a, sl) => a + rankValue(sl.as, false), 0);
  return { ok: true, type: 'seq', suit, slots, value };
}

// ---------------- Состояние игры ----------------

function newGame(players, opts = {}) {
  // players: [{id, name}]
  if (players.length < 2 || players.length > 8) throw new Error('Нужно от 2 до 8 игроков');
  return {
    players: players.map(p => ({ id: p.id, name: p.name, total: 0 })),
    jokers: opts.jokers ?? 4,
    dealer: Math.floor((opts.rnd || Math.random)() * players.length),
    round: 0,
    rounds: [], // история очков
    state: null,
    finished: false,
    winners: null,
  };
}

function startRound(game, rnd = Math.random) {
  const n = game.players.length;
  if (game.round > 0) game.dealer = (game.dealer + 1) % n;
  game.round++;
  const deck = shuffle(makeDeck(game.jokers), rnd);
  const hands = game.players.map(() => []);
  const first = (game.dealer + 1) % n;
  for (let i = 0; i < n; i++) {
    const cnt = i === first ? 13 : 12;
    for (let k = 0; k < cnt; k++) hands[i].push(deck.pop());
  }
  game.state = {
    hands,
    deck,
    bridge: [deck.pop()], // мост начинается картой сдающего
    melds: [], // {id, owner, type, slots:[{card, as, by}]}
    opened: game.players.map(() => false),
    turn: first,
    phase: 'play', // первый ход — без добора
    firstTurn: true,
    meldSeq: 0,
    log: [`Раунд ${game.round}. Сдаёт ${game.players[game.dealer].name}.`],
    roundOver: false,
    roundResult: null,
  };
  return game;
}

class GameError extends Error {}
const fail = m => { throw new GameError(m); };

function seatOf(game, playerId) {
  const i = game.players.findIndex(p => p.id === playerId);
  if (i < 0) fail('Вы не участник игры');
  return i;
}

function assertTurn(game, seat, phase) {
  const st = game.state;
  if (!st || st.roundOver) fail('Раунд не идёт');
  if (st.turn !== seat) fail('Сейчас не ваш ход');
  if (phase && st.phase !== phase) fail(phase === 'draw' ? 'Вы уже взяли карты в этот ход' : 'Сначала возьмите карту из колоды или моста');
}

function takeFromHand(hand, ids) {
  if (!Array.isArray(ids) || ids.length === 0) fail('Не выбраны карты');
  if (new Set(ids).size !== ids.length) fail('Карты повторяются');
  const cards = ids.map(id => hand.find(c => c.id === id) || fail('Такой карты нет у вас на руках'));
  return cards;
}

function removeFromHand(hand, cards) {
  for (const c of cards) hand.splice(hand.indexOf(c), 1);
}

function refillDeck(st, rnd) {
  // Колода кончилась: мост становится колодой, первая сброшенная карта начнёт новый мост.
  st.deck = shuffle(st.bridge.splice(0), rnd);
  st.log.push('Колода закончилась — мост стал колодой.');
}

function drawDeck(game, playerId, rnd = Math.random) {
  const seat = seatOf(game, playerId);
  assertTurn(game, seat, 'draw');
  const st = game.state;
  if (st.deck.length === 0) refillDeck(st, rnd);
  if (st.deck.length === 0) fail('Карт не осталось');
  const c = st.deck.pop();
  st.hands[seat].push(c);
  st.phase = 'play';
  st.log.push(`${game.players[seat].name} берёт из колоды.`);
  return c;
}

function takeBridge(game, playerId, index) {
  const seat = seatOf(game, playerId);
  assertTurn(game, seat, 'draw');
  const st = game.state;
  if (!Number.isInteger(index) || index < 0 || index >= st.bridge.length) fail('Нет такой карты в мосте');
  const taken = st.bridge.splice(index);
  st.hands[seat].push(...taken);
  st.phase = 'play';
  st.log.push(`${game.players[seat].name} забирает из моста ${taken.length} карт(ы).`);
  return taken;
}

// groups: [[cardId,...], ...] — новые выкладки за одно действие (для открытия нужно ≥30 очков суммарно).
function meld(game, playerId, groups) {
  const seat = seatOf(game, playerId);
  assertTurn(game, seat, 'play');
  const st = game.state;
  const hand = st.hands[seat];
  if (!Array.isArray(groups) || groups.length === 0) fail('Нет комбинаций');
  const all = groups.flat();
  if (new Set(all).size !== all.length) fail('Одна карта в двух комбинациях');
  takeFromHand(hand, all);
  if (hand.length - all.length < 1) fail('Нужно оставить карту для сброса');
  const results = groups.map(g => {
    const r = analyzeMeld(takeFromHand(hand, g));
    if (!r.ok) fail(r.error);
    return r;
  });
  const total = results.reduce((a, r) => a + r.value, 0);
  if (!st.opened[seat] && total < OPEN_MIN) fail(`Для открытия нужно не меньше ${OPEN_MIN} очков (сейчас ${total})`);
  for (const r of results) {
    removeFromHand(hand, r.slots.map(s => s.card));
    st.melds.push({ id: ++st.meldSeq, owner: seat, type: r.type, slots: r.slots.map(s => ({ ...s, by: seat })) });
  }
  if (!st.opened[seat]) { st.opened[seat] = true; st.log.push(`${game.players[seat].name} открывается (${total} очков).`); }
  else st.log.push(`${game.players[seat].name} выкладывает ${results.length} комб. (${total} очков).`);
}

function addToMeld(game, playerId, meldId, cardIds) {
  const seat = seatOf(game, playerId);
  assertTurn(game, seat, 'play');
  const st = game.state;
  if (!st.opened[seat]) fail('Дополнять выкладки можно только после открытия');
  const m = st.melds.find(x => x.id === meldId) || fail('Нет такой выкладки');
  const hand = st.hands[seat];
  const cards = takeFromHand(hand, cardIds);
  if (hand.length - cards.length < 1) fail('Нужно оставить карту для сброса');
  const r = analyzeMeld([...m.slots.map(s => s.card), ...cards]);
  if (!r.ok) fail(r.error);
  if (r.type !== m.type) fail('Нельзя превратить выкладку в другой тип');
  const byId = new Map(m.slots.map(s => [s.card.id, s.by]));
  m.slots = r.slots.map(s => ({ ...s, by: byId.has(s.card.id) ? byId.get(s.card.id) : seat }));
  removeFromHand(hand, cards);
  st.log.push(`${game.players[seat].name} дополняет выкладку ${game.players[m.owner].name}.`);
}

function discard(game, playerId, cardId, rnd = Math.random) {
  const seat = seatOf(game, playerId);
  assertTurn(game, seat, 'play');
  const st = game.state;
  const hand = st.hands[seat];
  const [c] = takeFromHand(hand, [cardId]);
  removeFromHand(hand, [c]);
  st.bridge.push(c);
  st.firstTurn = false;
  st.log.push(`${game.players[seat].name} сбрасывает ${cardLabel(c)}.`);
  if (hand.length === 0) return endRound(game, seat);
  st.turn = (st.turn + 1) % game.players.length;
  st.phase = 'draw';
  return null;
}

function cardLabel(c) {
  if (c.joker) return 'джокер';
  return rankName(c.rank) + ({ S: '♠', H: '♥', D: '♦', C: '♣' })[c.suit];
}

function endRound(game, winnerSeat) {
  const st = game.state;
  const res = game.players.map((p, i) => {
    let table = 0;
    for (const m of st.melds) {
      const aceSet = m.type === 'set' && m.slots[0].as === 1;
      for (const s of m.slots) if (s.by === i) table += rankValue(s.as, aceSet);
    }
    const hand = st.hands[i].reduce((a, c) => a + handValue(c), 0);
    return { seat: i, table, hand, score: table - hand };
  });
  res.forEach(r => { game.players[r.seat].total += r.score; });
  st.roundOver = true;
  st.roundResult = { winner: winnerSeat, scores: res };
  game.rounds.push(res.map(r => r.score));
  st.log.push(winnerSeat == null ? 'Раунд завершён.' : `${game.players[winnerSeat].name} закрывает раунд!`);
  const max = Math.max(...game.players.map(p => p.total));
  if (max >= TARGET) {
    game.finished = true;
    game.winners = game.players.map((p, i) => i).filter(i => game.players[i].total === max);
  }
  return st.roundResult;
}

// Проекция состояния для конкретного игрока (seat) или для администратора (seat = 'god').
function view(game, seat) {
  const st = game.state;
  const god = seat === 'god';
  return {
    round: game.round,
    dealer: game.dealer,
    finished: game.finished,
    winners: game.winners,
    rounds: game.rounds,
    jokers: game.jokers,
    players: game.players.map((p, i) => ({
      id: p.id, name: p.name, total: p.total,
      cards: st ? st.hands[i].length : 0,
      opened: st ? st.opened[i] : false,
      hand: st && (god || i === seat || st.roundOver) ? st.hands[i] : undefined,
    })),
    you: god ? null : seat,
    state: st && {
      deck: st.deck.length,
      bridge: st.bridge,
      melds: st.melds,
      turn: st.turn,
      phase: st.phase,
      log: st.log.slice(-30),
      roundOver: st.roundOver,
      roundResult: st.roundResult,
    },
  };
}

module.exports = {
  SUITS, OPEN_MIN, TARGET, makeDeck, shuffle, rankValue, handValue, analyzeMeld,
  newGame, startRound, drawDeck, takeBridge, meld, addToMeld, discard, endRound, view, GameError, cardLabel,
};
