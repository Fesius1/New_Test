// Игровой движок «Тысячи Благого». Сервер — единственный источник истины.
// Любое действие сначала полностью проверяется и только потом меняет состояние.
import {
  SUITS, OPEN_MIN, TARGET, WIN_BONUS, KANTRAME_MULT, MAX_RESHUFFLES,
  validateMeld, canSwapJoker, slotsValue, handPenalty, rankValue, cardLabel,
} from '../shared/rules.js';

import { randomInt } from 'node:crypto';

/** Равномерное число [0, 1) из криптографического генератора. */
const cryptoRnd = () => randomInt(0, 2 ** 47) / 2 ** 47;

export class GameError extends Error {}
const fail = m => { throw new GameError(m); };

export const DECK_JOKERS = 4;

export function makeDeck(jokers = DECK_JOKERS) {
  const deck = [];
  for (let d = 0; d < 2; d++) {
    for (const suit of SUITS) for (let rank = 1; rank <= 13; rank++) deck.push({ id: `${d}${suit}${rank}`, suit, rank, joker: false });
  }
  for (let j = 0; j < jokers; j++) deck.push({ id: `J${j}`, suit: null, rank: 0, joker: true, color: j % 2 ? 'red' : 'black' });
  return deck;
}

/**
 * Тасование Фишера — Йейтса: каждая из 108! раскладок равновероятна. Без заданного rnd берётся
 * криптографический генератор (crypto.randomInt) — у Math.random всего 128 бит состояния, этого мало на 108!.
 * Заданный rnd — только для «Расклада дня» (одна сдача у всех) и тестов.
 */
export function shuffle(arr, rnd = null) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = rnd ? Math.floor(rnd() * (i + 1)) : randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// ---------------- Партия ----------------

// ---------- Режимы стола ----------
/** «Хаос»: в начале каждого раунда выпадает модификатор, он действует весь раунд. */
export const CHAOS = [
  { id: 'double', name: 'Двойные очки', desc: 'все очки этого раунда удваиваются' },
  { id: 'nobridge', name: 'Мост закрыт', desc: 'из моста брать нельзя, только из колоды' },
  { id: 'freebridge', name: 'Открытый мост', desc: 'из моста можно брать и до открытия' },
  { id: 'open50', name: 'Высокий порог', desc: 'открытие — от 50 очков' },
  { id: 'heavyjoker', name: 'Тяжёлые джокеры', desc: 'джокер на руке в конце раунда — минус 60' },
  { id: 'bonus100', name: 'Щедрое закрытие', desc: 'за закрытие раунда +100 вместо +30' },
  { id: 'nominus', name: 'Без минусов', desc: 'карты на руке в конце раунда не вычитаются' },
];
export const TARGETS = [1000, 500];
const mod = game => game.state?.mod || null;
/** Домашние правила стола: те же модификаторы, что в «Хаосе», но действуют всю партию. «Двойные очки» не берём — от них ничего не меняется. */
export const HOUSE_RULES = CHAOS.filter(m => m.id !== 'double');
export const cleanHouse = list => {
  const ids = [...new Set((Array.isArray(list) ? list : []).map(String))].filter(id => HOUSE_RULES.some(m => m.id === id));
  return ids.includes('nobridge') ? ids.filter(id => id !== 'freebridge') : ids;
};
/** Действует ли правило: модификатор раунда «Хаоса» или домашнее правило стола. */
export const has = (game, id) => mod(game) === id || !!game.house?.includes(id);
export const openMin = game => (has(game, 'open50') ? 50 : OPEN_MIN);
export const canBridge = (game, seat) => !has(game, 'nobridge') && (game.state.opened[seat] || has(game, 'freebridge'));
export const targetOf = game => game.target || TARGET;

/** players: [{ id, name, bot? }]; target — до скольких очков (1000 или 500); chaos — режим «Хаос». */
export function newGame(players, { rnd = Math.random, target = TARGET, chaos = false, house = [], teams = false } = {}) {
  if (teams && players.length !== 4) fail('Командная игра — ровно 4 игрока');
  if (players.length < 2 || players.length > 8) fail('Нужно от 2 до 8 игроков');
  return {
    players: players.map(p => ({ id: p.id, name: p.name, bot: !!p.bot, level: p.bot ? (p.level || 3) : null, persona: p.bot ? p.persona || null : undefined, styleW: p.bot && p.styleW ? p.styleW : undefined, out: false, total: 0, minTotal: 0 })),
    dealer: Math.floor(rnd() * players.length),
    round: 0,
    rounds: [],
    state: null,
    finished: false,
    winners: null,
    target: TARGETS.includes(target) ? target : TARGET,
    chaos: !!chaos, house: cleanHouse(house), teams: teams ? [[0, 2], [1, 3]] : null,
    events: [],
    // Статистика партии для достижений.
    track: players.map(() => gameTrack()),
  };
}

const gameTrack = () => ({
  roundWins: 0, streak: 0, maxStreak: 0, kantrame: 0, negRound: false, maxBehind: 0, firstReach: null, bridgeTakes: 0,
  posStreak: 0, maxPosStreak: 0, noOpenStreak: 0, maxNoOpen: 0, lastKantrame: 0, kantrameRow: false,
  ledAll: true, lastAfter5: false, firstRound: null, hit995: false, hit500: false, roundStreak: 0, maxRoundStreak: 0, foreignAceSets: 0,
});
const roundTrack = () => ({ turns: 0, bridgeTakes: 0, addsOthers: 0, swaps: 0, jokersMelded: 0, deckDraws: 0, bridgeCards: 0, setsClosed: 0 });
const freshTurn = (startHand = 0) => ({
  drew: null, newMelds: 0, adds: 0, meldValue: 0,
  bridgeTakes: 0, bridgeCards: 0, swaps: 0, newSets: 0, newSeqs: 0, jokers: 0, startHand,
});

const active = game => game.players.map((p, i) => i).filter(i => !game.players[i].out);

function nextSeat(game, from) {
  const n = game.players.length;
  for (let k = 1; k <= n; k++) {
    const i = (from + k) % n;
    if (!game.players[i].out) return i;
  }
  return from;
}

export function startRound(game, rnd = null, { cut = 0, cutBy = null } = {}) {
  const R = rnd || cryptoRnd;
  if (game.finished) fail('Партия окончена');
  if (game.state && !game.state.roundOver) fail('Раунд ещё идёт');
  if (game.round > 0) game.dealer = nextSeat(game, game.dealer);
  else if (game.players[game.dealer].out) game.dealer = nextSeat(game, game.dealer);
  game.round++;
  let deck = shuffle(makeDeck(), rnd);
  // Игрок подснимает колоду: cut верхних карт уходят под низ (верх колоды — конец массива).
  const n = Math.max(0, Math.min(deck.length - 1, Math.floor(Number(cut) || 0)));
  if (n) deck = [...deck.slice(deck.length - n), ...deck.slice(0, deck.length - n)];
  game.lastCut = n ? { seat: cutBy, n } : null;
  const hands = game.players.map(() => []);
  const first = nextSeat(game, game.dealer);
  for (const i of active(game)) {
    const count = i === first ? 13 : 12;
    for (let k = 0; k < count; k++) hands[i].push(deck.pop());
  }
  game.state = {
    hands,
    deck,
    bridge: [deck.pop()], // мост начинается картой сдающего
    melds: [],            // { id, owner, type, slots: [{ card, as, by }] }
    opened: game.players.map(() => false),
    onTable: game.players.map(() => false), // выкладывал ли игрок карты до начала текущего хода
    turn: first,
    phase: 'play',        // первый ход — без добора
    meldSeq: 0,
    log: [`Раунд ${game.round}. Сдаёт ${game.players[game.dealer].name}.${n && cutBy != null ? ` Колоду подснял(а) ${game.players[cutBy].name} — на ${n}.` : ''}`],
    roundOver: false,
    roundResult: null,
    // Статистика раунда для достижений.
    turnInfo: freshTurn(13),
    undo: [],             // снимки для отмены действий текущего хода (взятие из колоды отменить нельзя)
    reshuffles: 0,
    track: game.players.map(() => roundTrack()),
    jokerHeld: game.players.map(() => ({})), // id джокера → номер хода, с которого он на руках
    fromBridge: game.players.map(() => []),  // открытая информация: что каждый забирал из моста
  };
  // Золотые карты: две случайные карты колоды (после сдачи — на старте на руки не попадают).
  // Пока золотая лежит верхней, рубашка колоды золотая; кто возьмёт её из колоды — получит в альбом.
  {
    // Сколько золотых: игроков − 1 (но хотя бы одна). Чем выше карта, тем реже она золотая: шаг ×0,88 от двойки к тузу,
    // джокер — самый редкий (≈ 1 % всех золотых). Вариант «Б — заметная», выбран создателем.
    const pool = [...game.state.deck];
    const gold = [];
    const count = Math.max(1, game.players.filter(p => !p.out).length - 1);
    for (let k = 0; k < count && pool.length; k++) {
      const w = pool.map(goldWeight);
      let r = R() * w.reduce((a, b) => a + b, 0), i = 0;
      while (i < pool.length - 1 && (r -= w[i]) > 0) i++;
      gold.push(pool.splice(i, 1)[0].id);
    }
    // За раунд из колоды берут ≈18 карт, а в ней 60–80: золотые кладём в верхние GOLD_ZONE карт (в случайное место),
    // иначе до трёх из четырёх золотых никто не доходит. Колода остаётся перестановкой — меняем местами.
    const deck = game.state.deck;
    const zone = Math.min(deck.length, GOLD_ZONE);
    const top = deck.length - zone;
    for (const id of gold) {
      const from = deck.findIndex(c => c.id === id);
      if (from >= top) continue;
      let to;
      do to = top + Math.floor(R() * zone); while (gold.includes(deck[to].id) && zone > gold.length);
      [deck[from], deck[to]] = [deck[to], deck[from]];
    }
    game.state.gold = gold;
    game.state.goldTaken = [];
  }
  if (game.chaos) {
    // Модификатор раунда; подряд один и тот же не выпадает.
    const pool = CHAOS.filter(m => m.id !== game.lastMod);
    const m = pool[Math.floor(R() * pool.length)];
    game.state.mod = game.lastMod = m.id;
    log(game, `Хаос: «${m.name}» — ${m.desc}.`);
  }
  for (const i of active(game)) {
    for (const c of hands[i]) if (c.joker) game.state.jokerHeld[i][c.id] = 0;
    jokerCount(game, i);
  }
  return game;
}

// ---------------- Проверки ----------------

function seatOf(game, playerId) {
  const i = game.players.findIndex(p => p.id === playerId);
  if (i < 0) fail('Вы не участник игры');
  return i;
}

function turnOf(game, playerId, phase) {
  const st = game.state;
  if (!st || st.roundOver) fail('Раунд не идёт');
  const seat = seatOf(game, playerId);
  if (st.turn !== seat) fail('Сейчас не ваш ход');
  if (phase === 'draw' && st.phase !== 'draw') fail('Вы уже взяли карты в этот ход');
  if (phase === 'play' && st.phase !== 'play') fail('Сначала возьмите карту из колоды или моста');
  return seat;
}

function pick(hand, ids) {
  if (!Array.isArray(ids) || ids.length === 0) fail('Не выбраны карты');
  if (new Set(ids).size !== ids.length) fail('Карты повторяются');
  return ids.map(id => hand.find(c => c.id === id) || fail('Такой карты нет у вас на руках'));
}

function removeCards(hand, cards) {
  for (const c of cards) hand.splice(hand.indexOf(c), 1);
}

const name = (game, seat) => game.players[seat].name;
const emit = (game, ev) => game.events.push(ev);
/** Вес карты при выборе золотых: двойка 1, тройка 0,88 … туз 0,88¹², джокер 0,88¹⁵. */
/** Золотые карты лежат среди верхних 20 карт колоды — туда за раунд обычно доходят. */
export const GOLD_ZONE = 20;
export const goldWeight = c => (c.joker ? 0.88 ** 15 : 0.88 ** ((c.rank === 1 ? 14 : c.rank) - 2));
const log = (game, text) => game.state.log.push(text);

function onCardsTaken(game, seat, cards) {
  const st = game.state;
  for (const c of cards) if (c.joker) st.jokerHeld[seat][c.id] = st.track[seat].turns;
  jokerCount(game, seat);
}

function jokerCount(game, seat) {
  const n = game.state.hands[seat].filter(c => c.joker).length;
  if (n >= 3) emit(game, { type: 'jokersInHand', seat, count: n });
  if (n >= 4) emit(game, { type: 'fourJokers', seat });
}

/** Джокеры, ушедшие из руки на стол: учёт для достижений. */
function onJokersPlaced(game, seat, cards) {
  const st = game.state;
  for (const c of cards) {
    if (!c.joker) continue;
    st.track[seat].jokersMelded++;
    st.turnInfo.jokers++;
    const since = st.jokerHeld[seat][c.id];
    if (since != null && st.track[seat].turns - since >= 10) emit(game, { type: 'jokerKept', seat });
    delete st.jokerHeld[seat][c.id];
  }
}

// ---------------- Отмена действий в свой ход ----------------
// Перед каждым отменяемым действием (мост, выкладка, подкладывание, замена джокера) сохраняется снимок.
// Взятие из колоды и сброс очищают снимки: карту из колоды «развидеть» нельзя, а сброс завершает ход.
// События (для достижений) остаются в снимке, поэтому за отменённое действие ничего не засчитывается.

function snapshot(game) {
  const { undo, ...state } = game.state;
  return structuredClone({ state, events: game.events, track: game.track });
}

function withUndo(game, fn) {
  const snap = snapshot(game);
  const result = fn();
  game.state.undo.push(snap);
  return result;
}

/**
 * Приведение сохранённой партии к текущему формату (столы, сохранённые старой версией сервера).
 * Вызывается при загрузке столов из базы.
 */
export function migrate(game) {
  if (!game) return game;
  game.events ??= [];
  game.target ??= TARGET;
  game.chaos ??= false;
  game.house ??= [];
  game.teams ??= null;
  const st = game.state;
  if (st) {
    st.undo ??= [];
    st.turnInfo = { ...freshTurn(), ...st.turnInfo };
    st.fromBridge ??= game.players.map(() => []);
    st.reshuffles ??= 0;
    st.gold ??= [];
    st.goldTaken ??= [];
    st.track = game.players.map((_, i) => ({ ...roundTrack(), ...st.track?.[i] }));
  }
  game.track = game.players.map((_, i) => ({ ...gameTrack(), ...game.track?.[i] }));
  return game;
}

/** Можно ли сейчас что-то отменить (и пока нельзя засчитывать события хода). */
export const canUndo = game => !!game.state && !game.state.roundOver && game.state.undo.length > 0;

export function undo(game, playerId) {
  const st = game.state;
  if (!st || st.roundOver) fail('Раунд не идёт');
  const seat = seatOf(game, playerId);
  if (st.turn !== seat) fail('Сейчас не ваш ход');
  const snap = st.undo.pop() || fail('Отменять нечего');
  const stack = st.undo;
  game.state = { ...snap.state, undo: stack };
  game.events = snap.events;
  game.track = snap.track;
  log(game, `${name(game, seat)} отменяет действие.`);
  return null;
}

/**
 * Полный сет из четырёх настоящих карт (4-4-4-4) закрывается: очки остаются у тех, кто клал карты,
 * а сами карты переворачиваются и уходят в общую стопку закрытых выкладок.
 */
function closeFullSets(game, seat) {
  for (const m of game.state.melds) {
    if (!m.closed && m.type === 'set' && m.slots.length === 4 && m.slots.every(s => !s.card.joker)) {
      m.closed = true;
      game.state.track[seat].setsClosed++;
      if (m.owner !== seat && m.slots[0].as === 1) game.track[seat].foreignAceSets++;
      log(game, `Сет ${m.slots.map(s => cardLabel(s.card)).join(' ')} собран и закрыт.`);
      emit(game, { type: 'setClosed', seat, owner: m.owner, rank: m.slots[0].as, roundClosed: game.state.track[seat].setsClosed, foreignAceSets: game.track[seat].foreignAceSets });
    }
  }
}

// ---------------- Действия ----------------

export function drawDeck(game, playerId, rnd = Math.random) {
  const seat = turnOf(game, playerId, 'draw');
  const st = game.state;
  if (st.deck.length === 0) {
    // Предохранитель: если колода уже пересобиралась MAX_RESHUFFLES раз, раунд заканчивается без победителя —
    // иначе при «мёртвых» картах на руках у всех раунд может не закончиться никогда.
    if (st.bridge.length <= 1 || st.reshuffles >= MAX_RESHUFFLES) {
      log(game, `Колода закончилась в ${st.reshuffles + 1}-й раз — раунд окончен без победителя.`);
      return endRound(game, null);
    }
    // Колода кончилась: мост (кроме последней карты) перемешивается и становится колодой.
    const last = st.bridge.pop();
    st.deck = shuffle(st.bridge, rnd);
    st.bridge = [last];
    st.reshuffles++;
    log(game, 'Колода закончилась — мост перемешан и стал колодой.');
  }
  const card = st.deck.pop();
  st.hands[seat].push(card);
  st.phase = 'play';
  st.turnInfo.drew = 'deck';
  if (st.gold?.includes(card.id)) {
    st.gold = st.gold.filter(id => id !== card.id);
    st.goldTaken.push(card.id);
    log(game, `${name(game, seat)} берёт золотую карту!`);
    emit(game, { type: 'goldDraw', seat, card });
  }
  st.track[seat].deckDraws++;
  st.undo = []; // взятие из колоды не отменяется
  log(game, `${name(game, seat)} берёт из колоды.`);
  onCardsTaken(game, seat, [card]);
  return null;
}

export function takeBridge(game, playerId, index) {
  const st = game.state;
  // Добор: из моста можно брать несколько раз за ход, если в этот ход карты уже брались из моста (не из колоды).
  const again = st && st.phase === 'play' && st.turnInfo.drew === 'bridge';
  const seat = turnOf(game, playerId, again ? 'play' : 'draw');
  if (has(game, 'nobridge')) fail(game.house?.includes('nobridge') ? 'За этим столом мост закрыт (домашнее правило)' : 'Хаос: в этом раунде мост закрыт');
  if (!canBridge(game, seat)) fail(`Брать из моста можно после открытия (${openMin(game)}+ очков на столе)`);
  if (!Number.isInteger(index) || index < 0 || index >= st.bridge.length) fail('Нет такой карты в мосте');
  return withUndo(game, () => doTakeBridge(game, seat, index));
}

function doTakeBridge(game, seat, index) {
  const st = game.state;
  const all = index === 0;
  const taken = st.bridge.splice(index);
  st.hands[seat].push(...taken);
  st.phase = 'play';
  st.turnInfo.drew = 'bridge';
  st.turnInfo.takenIds = [...(st.turnInfo.takenIds || []), ...taken.map(c => c.id)];
  st.turnInfo.bridgeTakes++;
  st.turnInfo.bridgeCards += taken.length;
  st.track[seat].bridgeCards += taken.length;
  st.fromBridge[seat].push(...taken);
  st.track[seat].bridgeTakes++;
  game.track[seat].bridgeTakes++;
  log(game, `${name(game, seat)} забирает из моста: ${taken.length} шт.`);
  emit(game, {
    type: 'bridge', seat, count: taken.length, all, roundTakes: st.track[seat].bridgeTakes,
    turnTakes: st.turnInfo.bridgeTakes, turnCards: st.turnInfo.bridgeCards, roundCards: st.track[seat].bridgeCards,
  });
  onCardsTaken(game, seat, taken);
  return null;
}

/** groups: [{ type: 'set'|'seq', cards: [id, ...] (в порядке выкладки) }] */
export function meld(game, playerId, groups) {
  return withUndo(game, () => { doMeld(game, playerId, groups); closeFullSets(game, game.state.turn); });
}

function doMeld(game, playerId, groups) {
  const seat = turnOf(game, playerId, 'play');
  const st = game.state;
  const hand = st.hands[seat];
  if (!Array.isArray(groups) || groups.length === 0) fail('Нет комбинаций');
  const allIds = groups.flatMap(g => (Array.isArray(g?.cards) ? g.cards : fail('Неверная комбинация')));
  pick(hand, allIds);
  if (hand.length - allIds.length < 1) fail('Нужно оставить карту для сброса');
  const results = groups.map(g => {
    const r = validateMeld(g.type, pick(hand, g.cards));
    if (!r.ok) fail(r.error);
    return r;
  });
  const total = results.reduce((a, r) => a + r.value, 0);
  const opening = !st.opened[seat];
  if (opening && total < openMin(game)) fail(`Для открытия нужно не меньше ${openMin(game)} очков (сейчас ${total})`);

  for (const r of results) {
    const cards = r.slots.map(s => s.card);
    removeCards(hand, cards);
    onJokersPlaced(game, seat, cards);
    const m = { id: ++st.meldSeq, owner: seat, type: r.type, slots: r.slots.map(s => ({ ...s, by: seat })) };
    st.melds.push(m);
    emit(game, { type: 'meld', seat, meld: m, created: true, ownMelds: st.melds.filter(x => x.owner === seat).length });
  }
  st.turnInfo.newMelds += results.length;
  st.turnInfo.newSets += results.filter(r => r.type === 'set').length;
  st.turnInfo.newSeqs += results.filter(r => r.type === 'seq').length;
  st.turnInfo.meldValue += total;
  st.opened[seat] = true;
  if (opening) {
    log(game, `${name(game, seat)} открывается: ${total} очков.`);
    emit(game, { type: 'open', seat, value: total, groups: results.length });
  } else {
    log(game, `${name(game, seat)} выкладывает комбинаций: ${results.length} (${total} очков).`);
  }
  return null;
}

/** Дополнение любой выкладки: low — карты в начало, high — в конец (для сета всё равно). */
export function addToMeld(game, playerId, meldId, { low = [], high = [] } = {}) {
  return withUndo(game, () => { doAddToMeld(game, playerId, meldId, { low, high }); closeFullSets(game, game.state.turn); });
}

function doAddToMeld(game, playerId, meldId, { low = [], high = [] } = {}) {
  if (game.state.melds.find(x => x.id === meldId)?.closed) fail('Эта выкладка закрыта');
  const seat = turnOf(game, playerId, 'play');
  const st = game.state;
  if (!st.opened[seat]) fail('Дополнять выкладки можно только после открытия');
  const m = st.melds.find(x => x.id === meldId) || fail('Нет такой выкладки');
  const hand = st.hands[seat];
  if (!Array.isArray(low) || !Array.isArray(high)) fail('Неверные карты');
  const lowCards = low.length ? pick(hand, low) : [];
  const highCards = high.length ? pick(hand, high) : [];
  const added = [...lowCards, ...highCards];
  if (!added.length) fail('Не выбраны карты');
  if (new Set(added.map(c => c.id)).size !== added.length) fail('Карты повторяются');
  if (hand.length - added.length < 1) fail('Нужно оставить карту для сброса');
  const r = validateMeld(m.type, [...lowCards, ...m.slots.map(s => s.card), ...highCards]);
  if (!r.ok) fail(r.error);

  const by = new Map(m.slots.map(s => [s.card.id, s.by]));
  m.slots = r.slots.map(s => ({ ...s, by: by.has(s.card.id) ? by.get(s.card.id) : seat }));
  removeCards(hand, added);
  onJokersPlaced(game, seat, added);
  st.turnInfo.adds++;
  if (m.owner !== seat) st.track[seat].addsOthers++;
  log(game, `${name(game, seat)} дополняет выкладку игрока ${name(game, m.owner)}.`);
  emit(game, { type: 'meld', seat, meld: m, created: false, added: added.length, others: m.owner !== seat, addsOthers: st.track[seat].addsOthers });
  return null;
}

/** Забрать джокера со стола, положив вместо него карту, которую он изображает. */
export function swapJoker(game, playerId, meldId, jokerId, cardId) {
  return withUndo(game, () => { doSwapJoker(game, playerId, meldId, jokerId, cardId); closeFullSets(game, game.state.turn); });
}

function doSwapJoker(game, playerId, meldId, jokerId, cardId) {
  if (game.state.melds.find(x => x.id === meldId)?.closed) fail('Эта выкладка закрыта');
  const seat = turnOf(game, playerId, 'play');
  const st = game.state;
  if (!st.opened[seat]) fail('Менять джокеров можно только после открытия');
  const m = st.melds.find(x => x.id === meldId) || fail('Нет такой выкладки');
  const hand = st.hands[seat];
  const [card] = pick(hand, [cardId]);
  const ok = canSwapJoker(m, jokerId, card);
  if (!ok.ok) fail(ok.error);
  const slot = m.slots.find(s => s.card.id === jokerId);
  const joker = slot.card;
  slot.card = card;
  slot.by = seat;
  removeCards(hand, [card]);
  hand.push(joker);
  st.track[seat].swaps++;
  st.turnInfo.swaps++;
  log(game, `${name(game, seat)} забирает джокера со стола.`);
  emit(game, { type: 'swap', seat, roundSwaps: st.track[seat].swaps, turnSwaps: st.turnInfo.swaps });
  onCardsTaken(game, seat, [joker]);
  return null;
}

export function discard(game, playerId, cardId) {
  const seat = turnOf(game, playerId, 'play');
  const st = game.state;
  const hand = st.hands[seat];
  const [card] = pick(hand, [cardId]);
  removeCards(hand, [card]);
  st.bridge.push(card);
  st.undo = []; // сброс завершает ход — дальше отменять нельзя
  log(game, `${name(game, seat)} сбрасывает ${cardLabel(card)}.`);
  emit(game, { type: 'turnEnd', seat, info: { ...st.turnInfo }, closed: hand.length === 0 });
  if (hand.length === 0) {
    st.closeInfo = {
      turnsBefore: st.track[seat].turns, drew: st.turnInfo.drew, deckLeft: st.deck.length,
      lastCard: card, reshuffles: st.reshuffles, jokersMelded: st.track[seat].jokersMelded,
      startHand: st.turnInfo.startHand, bridgeCards: st.turnInfo.bridgeCards, deckDraws: st.track[seat].deckDraws,
      ownJokers: st.melds.filter(m => m.owner === seat).reduce((a, m) => a + m.slots.filter(s => s.card.joker).length, 0),
    };
    return endRound(game, seat);
  }
  st.track[seat].turns++;
  st.undo = [];
  for (const m of st.melds) for (const s of m.slots) st.onTable[s.by] = true;
  st.turn = nextSeat(game, seat);
  st.turnInfo = freshTurn(st.hands[st.turn].length);
  st.phase = 'draw';
  return null;
}

/** Игрок выбывает («продолжить без него»): карты уходят под колоду, ход переходит дальше. */
export function removePlayer(game, seat, rnd = Math.random) {
  const p = game.players[seat] || fail('Нет такого игрока');
  if (p.out) fail('Игрок уже выбыл');
  p.out = true;
  const st = game.state;
  if (st && !st.roundOver) {
    st.deck.unshift(...shuffle(st.hands[seat].splice(0), rnd));
    log(game, `${p.name} выбывает из партии.`);
    if (st.turn === seat) { st.turn = nextSeat(game, seat); st.phase = 'draw'; }
  }
  if (active(game).length < 2) finishGame(game);
  return null;
}

/** Место игрока занимает бот. */
export function replaceWithBot(game, seat, botName, level = 3) {
  const p = game.players[seat] || fail('Нет такого игрока');
  if (p.out) fail('Игрок уже выбыл');
  p.bot = true;
  p.level = level;
  if (botName) p.name = botName;
  if (game.state) log(game, `Место игрока занимает бот ${p.name}.`);
  return null;
}

// ---------------- Подсчёт ----------------

function endRound(game, winner) {
  const st = game.state;
  const firstRound = game.round === 1;
  const kantrame = winner != null && !st.onTable[winner];
  const scores = game.players.map((p, seat) => {
    if (p.out) return { seat, table: 0, hand: 0, bonus: 0, score: 0, out: true };
    let table = 0;
    for (const m of st.melds) {
      const own = m.slots.filter(s => s.by === seat);
      if (own.length) table += own.reduce((a, s) => a + rankValue(s.as, m.type === 'set' && m.slots[0].as === 1), 0);
    }
    let hand = st.hands[seat].reduce((a, c) => a + (c.joker && has(game, 'heavyjoker') ? 60 : handPenalty(c)), 0);
    if (firstRound && table === 0) hand = 0; // в первом раунде без выкладок минуса нет
    if (has(game, 'nominus')) hand = 0;
    let score = table - hand;
    let bonus = 0;
    if (seat === winner) {
      bonus = has(game, 'bonus100') ? 100 : WIN_BONUS;
      score += bonus;
      if (kantrame) score *= KANTRAME_MULT;
    }
    if (st.mod === 'double') score *= 2;
    return { seat, table, hand, bonus, score };
  });
  const before = game.players.map(p => p.total);
  for (const s of scores) {
    const p = game.players[s.seat];
    p.total += s.score;
    p.minTotal = Math.min(p.minTotal, p.total);
  }
  const leader = Math.max(...game.players.filter(p => !p.out).map(p => p.total));
  game.players.forEach((p, i) => {
    const t = game.track[i];
    if (p.out) return;
    if (i === winner) { t.roundWins++; t.streak++; t.maxStreak = Math.max(t.maxStreak, t.streak); if (kantrame) t.kantrame++; }
    else t.streak = 0;
    if (scores[i].score < 0) t.negRound = true;
    t.maxBehind = Math.max(t.maxBehind, leader - p.total);
    if (t.firstReach == null && p.total >= targetOf(game)) t.firstReach = t.roundWins;
    // Для редких достижений.
    t.posStreak = scores[i].score > 0 ? t.posStreak + 1 : 0;
    t.maxPosStreak = Math.max(t.maxPosStreak, t.posStreak);
    t.noOpenStreak = st.opened[i] ? 0 : t.noOpenStreak + 1;
    t.maxNoOpen = Math.max(t.maxNoOpen, t.noOpenStreak);
    if (i === winner && kantrame) {
      if (t.lastKantrame === game.round - 1 && game.round > 1) t.kantrameRow = true;
      t.lastKantrame = game.round;
    }
    const rivals = game.players.filter((o, j) => j !== i && !o.out).map(o => o.total);
    if (!rivals.every(v => p.total > v)) t.ledAll = false;
    if (game.round === 5 && rivals.every(v => p.total < v)) t.lastAfter5 = true;
    if (game.round === 1) t.firstRound = scores[i].score;
    if (p.total === 995) t.hit995 = true;
    if (p.total === 500) t.hit500 = true;
    t.roundStreak = p.total > 0 && p.total % 100 === 0 ? t.roundStreak + 1 : 0;
    t.maxRoundStreak = Math.max(t.maxRoundStreak, t.roundStreak);
  });
  st.roundOver = true;
  st.roundResult = { winner, kantrame, scores };
  game.rounds.push(scores.map(s => s.score));
  log(game, winner == null ? 'Колода исчерпана — раунд окончен.' : `${name(game, winner)} закрывает раунд${kantrame ? ' — КАНТРАМЕ!' : '!'}`);
  emit(game, {
    type: 'roundEnd', winner, kantrame, scores, before,
    close: winner == null ? null : st.closeInfo,
    jokersInHand: game.players.map((p, i) => st.hands[i].some(c => c.joker)),
    handSizes: st.hands.map(h => h.length),
    opened: [...st.opened],
  });
  if (game.teams ? game.teams.some((_, t) => teamTotal(game, t) >= teamTarget(game)) : game.players.some(p => p.total >= targetOf(game))) finishGame(game);
  return st.roundResult;
}

/** Командная игра 2×2: места 1 и 3 против 2 и 4, очки команды — сумма двоих, цель — в полтора раза выше обычной. */
export const teamTotal = (game, t) => game.teams[t].reduce((a, i) => a + game.players[i].total, 0);
export const teamTarget = game => Math.round(targetOf(game) * 1.5);

function finishGame(game) {
  if (game.finished) return;
  if (game.teams) {
    const tt = game.teams.map((_, t) => teamTotal(game, t));
    const best = Math.max(...tt);
    game.finished = true;
    game.winners = game.teams.filter((_, t) => tt[t] === best).flat();
    if (game.state) game.state.roundOver = true;
    emit(game, { type: 'gameEnd', winners: game.winners });
    return;
  }
  const contenders = game.players.map((p, i) => i).filter(i => !game.players[i].out);
  const pool = contenders.length ? contenders : game.players.map((p, i) => i);
  const max = Math.max(...pool.map(i => game.players[i].total));
  game.finished = true;
  game.winners = pool.filter(i => game.players[i].total === max);
  if (game.state) game.state.roundOver = true;
  emit(game, { type: 'gameEnd', winners: game.winners });
}

export function drainEvents(game) {
  return game.events.splice(0);
}

/** Проекция для игрока seat (число) или для администратора ('god'). */
export function view(game, seat) {
  const st = game.state;
  const god = seat === 'god';
  return {
    round: game.round,
    dealer: game.dealer,
    target: targetOf(game),
    chaos: game.chaos,
    house: (game.house || []).map(id => HOUSE_RULES.find(m => m.id === id)).filter(Boolean),
    teams: game.teams ? game.teams.map((seats, t) => ({ seats, total: teamTotal(game, t) })) : null, teamTarget: game.teams ? teamTarget(game) : null,
    finished: game.finished,
    winners: game.winners,
    rounds: game.rounds,
    you: god || seat < 0 ? null : seat,
    players: game.players.map((p, i) => ({
      id: p.id, name: p.name, bot: p.bot, level: p.level, out: p.out, total: p.total,
      cards: st ? st.hands[i].length : 0,
      opened: st ? st.opened[i] : false,
      hand: st && (god || i === seat || st.roundOver) ? st.hands[i] : undefined,
    })),
    state: st && {
      deck: st.deck.length,
      bridge: st.bridge,
      melds: st.melds.map(m => ({ ...m, value: slotsValue(m.type, m.slots) })),
      turn: st.turn,
      phase: st.phase,
      canUndo: st.undo.length > 0,
      openMin: openMin(game),
      deckTopGold: !!st.deck.length && (st.gold || []).includes(st.deck[st.deck.length - 1].id),
      goldTaken: st.goldTaken || [],
      mod: st.mod ? CHAOS.find(m => m.id === st.mod) : null,
      canBridge: st.turn >= 0 && !st.roundOver ? canBridge(game, st.turn) : false,
      bridgeAgain: st.phase === 'play' && st.turnInfo.drew === 'bridge',
      log: st.log.slice(-40),
      roundOver: st.roundOver,
      roundResult: st.roundResult,
    },
  };
}
