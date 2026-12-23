import { styleOf } from './personas.js';
// Боты пяти уровней. Все играют только через функции движка — так же, как люди, без подглядывания в чужие руки.
//  1 Новичок      — берёт из колоды, выкладывает очевидное, сбрасывает почти наугад.
//  2 Любитель     — жадно собирает комбинации, без моста и замен джокеров.
//  3 Опытный      — подкладывает к чужим выкладкам, меняет джокеров, берёт верх моста.
//  4 Мастер       — оценка руки с подсчётом вышедших карт, глубокий мост, опасные сбросы, концовка.
//  5 Гроссмейстер — то же, плюс обученные веса, просчёт на ход вперёд, память о мосте и «подсказки»:
//                   видит верхнюю карту колоды и руки соперников (об этом честно сказано в интерфейсе).
import fs from 'node:fs';
import * as E from '../engine.js';
import { planExtension, canSwapJoker, handPenalty, rankValue, cyc } from '../../shared/rules.js';
import { bestMelds, potential, visibleCounts, fitsTable } from '../../shared/analysis.js';

export const BOT_LEVELS = [
  { level: 1, name: 'Новичок' },
  { level: 2, name: 'Любитель' },
  { level: 3, name: 'Опытный' },
  { level: 4, name: 'Мастер' },
  { level: 5, name: 'Гроссмейстер', note: 'видит карты соперников и колоду' },
];
export const DEFAULT_LEVEL = 3;
/** «Подсказки» Гроссмейстеру: знание рук соперников (для арены можно выключить). */
export const GRANDMASTER = { seeHands: true };

/** Веса оценки руки. Уровень 4 — ручная настройка, уровень 5 — результат обучения (bot/weights.json). */
export const BASE_WEIGHTS = {
  meld: 1.0,        // очки готовых комбинаций
  pair: 6,          // пара одного достоинства
  run: 6,           // две соседние карты одной масти
  gap: 3,           // карты через одну
  joker: 18,        // джокер на руках
  risk: 0.5,        // вес штрафа за карты на руках (умножается на близость конца раунда)
  danger: 6,        // сброс карты, которую соперник подложит
  deck: 4,          // ожидаемая польза карты из колоды
  bridgeCard: 2.5,  // цена каждой лишней карты, взятой из моста
  holdKantrame: 0,  // >0 — придерживать открытие ради кантраме
};

// weights.json: { "duel": {...} — для игры вдвоём, "table": {...} — для стола на 3+ игроков }.
function loadTrained() {
  const fallback = { duel: { ...BASE_WEIGHTS }, table: { ...BASE_WEIGHTS } };
  try {
    const raw = JSON.parse(fs.readFileSync(new URL('./weights.json', import.meta.url), 'utf8'));
    return { duel: { ...BASE_WEIGHTS, ...raw.duel }, table: { ...BASE_WEIGHTS, ...raw.table } };
  } catch {
    return fallback;
  }
}
let TRAINED = loadTrained();
/** Для арены: подменить веса уровня 5 (mode — 'duel' или 'table'). */
export const setTrainedWeights = (mode, w) => { TRAINED = { ...TRAINED, [mode]: { ...BASE_WEIGHTS, ...w } }; };
export const trainedWeights = () => structuredClone(TRAINED);

// ---------------- общие помощники ----------------

const tryAct = fn => {
  try { fn(); return true; } catch (e) { if (e instanceof E.GameError) return false; throw e; }
};

/** Насколько близок конец раунда (0…1): по самой маленькой руке среди открывшихся соперников. */
function endRisk(game, seat) {
  const st = game.state;
  let min = 99;
  game.players.forEach((p, i) => {
    if (i !== seat && !p.out && st.opened[i]) min = Math.min(min, st.hands[i].length);
  });
  if (min <= 2) return 1;
  if (min <= 4) return 0.7;
  if (min <= 7) return 0.45;
  return min === 99 ? 0.15 : 0.3;
}

/** Гроссмейстер видит руки соперников: насколько близок конец раунда — по их настоящим рукам. */
function exactRisk(game, seat) {
  const st = game.state;
  let best = 99;
  game.players.forEach((p, i) => {
    if (i === seat || p.out) return;
    const b = bestMelds(st.hands[i], { nodeLimit: 800 });
    const opened = st.opened[i] || b.value >= E.openMin(game);
    const dead = b.rest.filter(c => !(st.opened[i] && fitsTable(c, st.melds))).length;
    best = Math.min(best, opened ? dead : dead + 3);
  });
  if (best <= 1) return 1;
  if (best === 2) return 0.8;
  if (best === 3) return 0.6;
  return 0.3;
}

/** Кому из соперников сброс пригодится (по их настоящим рукам); ближайший по ходу весит больше. */
function exactNeed(card, game, seat) {
  const st = game.state;
  const n = game.players.length;
  let need = 0;
  for (let k = 1; k < n; k++) {
    const i = (seat + k) % n;
    if (game.players[i].out || !st.opened[i]) continue; // из моста берут только открывшиеся
    const hand = st.hands[i];
    const gain = bestMelds([...hand, card], { nodeLimit: 800 }).value - bestMelds(hand, { nodeLimit: 800 }).value;
    if (gain > 0 || fitsTable(card, st.melds)) need += 1 / k;
  }
  return need;
}

/** Не оставлять руку пустой: должна остаться карта на сброс. */
function keepOneCard(melds, handSize) {
  let used = melds.reduce((a, m) => a + m.cards.length, 0);
  if (used < handSize) return melds;
  // Сначала пробуем снять крайнюю карту с длинной комбинации, иначе убираем самую дешёвую.
  const out = melds.map(m => ({ ...m, cards: [...m.cards] }));
  const long = out.filter(m => m.cards.length >= 4).sort((a, b) => a.value - b.value)[0];
  if (long) { long.cards.pop(); return out; }
  out.sort((a, b) => a.value - b.value).shift();
  used = out.reduce((a, m) => a + m.cards.length, 0);
  return used < handSize ? out : [];
}

const toGroups = melds => melds.map(m => ({ type: m.type, cards: m.cards.map(c => c.id) }));

/**
 * Забрать джокеров со стола. Сет с джокером, где меньше четырёх карт, сначала дополняется
 * (по правилу 6-6-Дж + 6 → 6-6-6-Дж), и только следующая подходящая карта забирает джокера —
 * поэтому, если на руках есть обе такие карты, бот сначала докладывает одну.
 */
function swapJokers(game, seat) {
  const st = game.state;
  const p = game.players[seat];
  const hand = st.hands[seat];
  for (const m of st.melds) {
    if (m.closed || !m.slots.some(s => s.card.joker)) continue;
    if (m.type === 'set' && m.slots.length < 4) {
      const used = new Set(m.slots.filter(s => !s.card.joker).map(s => s.card.suit));
      const fit = hand.filter(c => !c.joker && c.rank === m.slots[0].as && !used.has(c.suit));
      const suits = new Set(fit.map(c => c.suit));
      // Нужны две разные недостающие масти: одна дополняет сет до четырёх, вторая забирает джокера.
      if (suits.size >= 2 && hand.length > 2) {
        const first = fit[0];
        tryAct(() => E.addToMeld(game, p.id, m.id, { high: [first.id] }));
      }
    }
    for (const s of [...m.slots]) {
      if (!s.card.joker || hand.length < 2) continue;
      const card = hand.find(c => canSwapJoker(m, s.card.id, c).ok);
      if (card) tryAct(() => E.swapJoker(game, p.id, m.id, s.card.id, card.id));
    }
  }
}

/** Можно ли этой картой забрать какого-нибудь джокера со стола прямо сейчас. */
function swapsJoker(card, melds) {
  if (card.joker) return false;
  return melds.some(m => !m.closed && m.slots.some(s => s.card.joker && canSwapJoker(m, s.card.id, card).ok));
}

function layOff(game, seat, { jokers = false, keep = 1, filter = () => true } = {}) {
  const st = game.state;
  const p = game.players[seat];
  const hand = st.hands[seat];
  let progress = true;
  while (progress && hand.length > keep) {
    progress = false;
    for (const card of [...hand]) {
      if (hand.length <= keep) break;
      if (card.joker && !jokers) continue;
      if (!filter(card)) continue;
      for (const m of st.melds) {
        const plan = planExtension(m, [card]);
        if (plan.ok && tryAct(() => E.addToMeld(game, p.id, m.id, { low: plan.low.map(c => c.id), high: plan.high.map(c => c.id) }))) {
          progress = true;
          break;
        }
      }
    }
  }
}

// ---------------- уровни 1–3: простые правила ----------------

function simpleUsefulness(card, hand) {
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

/**
 * «Опытный» заглядывает в мост глубже верхней карты: джокер или карты, которые сразу дают комбинации,
 * стоят того, чтобы забрать несколько карт. Оценка простая: прирост очков в комбинациях + джокер −
 * штраф за каждую лишнюю карту. Возвращает индекс, с которого брать, или −1.
 */
const JOKER_WORTH = 25, EXTRA_CARD = 4, DEEP_MIN = 12, DEEP_MAX = 10;
function deepBridge(st, hand) {
  const base = bestMelds(hand, { nodeLimit: 1500 }).value;
  let best = -1, bestGain = DEEP_MIN;
  const from = Math.max(0, st.bridge.length - DEEP_MAX);
  for (let i = st.bridge.length - 2; i >= from; i--) {
    const taken = st.bridge.slice(i);
    const jokers = taken.filter(c => c.joker).length;
    const melded = bestMelds([...hand, ...taken], { nodeLimit: 1500 }).value - base;
    if (!jokers && melded <= 0) continue;
    const gain = melded + JOKER_WORTH * jokers - EXTRA_CARD * (taken.length - 1);
    if (gain > bestGain) { bestGain = gain; best = i; }
  }
  return best;
}

function simpleStep(game, seat, level, rnd, deckRnd) {
  const st = game.state;
  const p = game.players[seat];
  const hand = st.hands[seat];

  if (st.phase === 'draw') {
    if (level >= 3 && E.canBridge(game, seat) && st.bridge.length) {
      const deep = deepBridge(st, hand);
      if (deep >= 0) return E.takeBridge(game, p.id, deep);
      const top = st.bridge[st.bridge.length - 1];
      const withTop = bestMelds([...hand, top], { maxJokers: 0 });
      if (withTop.used.has(top.id)) return E.takeBridge(game, p.id, st.bridge.length - 1);
    }
    return E.drawDeck(game, p.id, deckRnd);
  }

  if (level >= 3 && st.opened[seat]) swapJokers(game, seat);

  // После открытия джокеры идут в дело — иначе рука никогда не опустеет.
  const maxJokers = st.opened[seat] ? 4 : 2;
  const best = bestMelds(hand, { maxJokers });
  const melds = keepOneCard(best.melds, hand.length);
  const total = melds.reduce((a, m) => a + m.value, 0);
  if (melds.length && (st.opened[seat] || total >= E.openMin(game))) E.meld(game, p.id, toGroups(melds));

  if (st.opened[seat]) {
    if (level >= 2) {
      const own = level === 2 ? card => st.melds.some(m => m.owner === seat && planExtension(m, [card]).ok) : () => true;
      layOff(game, seat, { filter: own });
    }
    // Под конец раунда любой уровень подкладывает к столу (Новичок — только когда карт совсем мало),
    // иначе с одной-двумя картами закрыться невозможно.
    if (hand.length <= 4) layOff(game, seat, { jokers: true });
  }

  let card;
  const nonJokers = hand.filter(c => !c.joker);
  if (!nonJokers.length) card = hand[0];
  else if (level === 1) card = nonJokers[Math.floor(rnd() * nonJokers.length)];
  else card = [...hand].sort((a, b) => simpleUsefulness(a, hand) - simpleUsefulness(b, hand))[0];
  return E.discard(game, p.id, card.id);
}

// ---------------- уровни 4–5: оценка руки ----------------

/** Оценка руки: готовые комбинации + потенциал − риск штрафа. */
function evaluate(hand, ctx) {
  const b = bestMelds(hand, { nodeLimit: 1500 });
  let dead = 0;
  for (const c of b.rest) dead += c.joker ? 0 : (ctx.opened && fitsTable(c, ctx.melds) ? 0 : handPenalty(c));
  const w = ctx.w;
  return w.meld * b.value + potential(b.rest, ctx.seen, w) - w.risk * ctx.risk * dead;
}

function discardDanger(card, ctx) {
  if (card.joker) return 100;
  let d = 0;
  if (fitsTable(card, ctx.melds)) d += 1;
  return d * (1 + rankValue(card.rank) / 10);
}

/** Карты, которые ещё могут прийти: [{ card, weight }] по видимым картам (по 2 экземпляра, джокеров 4). */
function unseenPool(seen, st, seat) {
  const pool = [];
  for (const suit of ['S', 'H', 'D', 'C']) {
    for (let rank = 1; rank <= 13; rank++) {
      const left = 2 - (seen.get(suit + rank) || 0);
      if (left > 0) pool.push({ card: { id: `?${suit}${rank}`, suit, rank, joker: false }, weight: left });
    }
  }
  let jokersSeen = st.hands[seat].filter(c => c.joker).length + st.bridge.filter(c => c.joker).length;
  for (const m of st.melds) jokersSeen += m.slots.filter(s => s.card.joker).length;
  if (jokersSeen < 4) pool.push({ card: { id: '?J', suit: null, rank: 0, joker: true }, weight: 4 - jokersSeen });
  return pool;
}

/** Ожидаемая оценка руки после следующего добора из колоды (точное матожидание по невидимым картам). */
function expectedAfterDraw(rest, ctx, pool) {
  // Карта, которая ни с чем в руке не связана (другой номинал и не ближе 2 по масти), не меняет ни комбинаций,
  // ни потенциала — только добавляет свой штраф. Для неё оценка считается формулой, без перебора (тот же результат).
  const ranks = new Set();
  const near = new Set();
  for (const c of rest) {
    if (c.joker) continue;
    ranks.add(c.rank);
    for (let d = -2; d <= 2; d++) near.add(c.suit + cyc(c.rank + d));
  }
  const base = evaluate(rest, ctx);
  let total = 0;
  let weight = 0;
  for (const { card, weight: w } of pool) {
    const related = card.joker || ranks.has(card.rank) || near.has(card.suit + card.rank);
    const v = related ? evaluate([...rest, card], ctx)
      : base - ctx.w.risk * ctx.risk * (ctx.opened && fitsTable(card, ctx.melds) ? 0 : handPenalty(card));
    total += w * v;
    weight += w;
  }
  return weight ? total / weight : base;
}

/** Насколько карта нужна соперникам — по тому, что они открыто брали из моста. */
function opponentNeed(card, st, seat) {
  if (card.joker) return 3;
  let need = 0;
  st.fromBridge.forEach((cards, i) => {
    if (i === seat) return;
    for (const c of cards) {
      if (c.joker) continue;
      if (c.rank === card.rank && c.suit !== card.suit) need += 1;
      if (c.suit === card.suit) {
        const d = Math.min((c.rank - card.rank + 13) % 13, (card.rank - c.rank + 13) % 13);
        if (d === 1) need += 1; else if (d === 2) need += 0.4;
      }
    }
  });
  return need;
}

function smartStep(game, seat, level, rnd, deckRnd) {
  const st = game.state;
  const p = game.players[seat];
  const hand = st.hands[seat];
  const activePlayers = game.players.filter(x => !x.out).length;
  const base = p.weights || (level >= 5 ? TRAINED[activePlayers <= 2 ? 'duel' : 'table'] : BASE_WEIGHTS); // p.weights — только для арены
  // Характер персонажа поправляет веса (Шулер жаднее к мосту, Профессор осторожнее и т. д.).
  const w = p.weights ? base : { ...base, ...(styleOf(p.persona)?.w || {}), ...(p.styleW || {}) }; // styleW — «тень» игрока
  const ctx = {
    w,
    opened: st.opened[seat],
    melds: st.melds,
    seen: visibleCounts(st, seat),
    risk: level >= 5 && GRANDMASTER.seeHands ? exactRisk(game, seat) : endRisk(game, seat),
  };

  if (st.phase === 'draw') {
    if (E.canBridge(game, seat) && st.bridge.length) {
      const base = evaluate(hand, ctx);
      const baseMelds = bestMelds(hand, { nodeLimit: 1500 }).value;
      let bestIdx = -1;
      // Гроссмейстер знает верхнюю карту колоды и сравнивает мост с ней; остальные оценивают колоду по весу.
      const top = st.deck[st.deck.length - 1];
      let bestGain = level >= 5 && top ? evaluate([...hand, top], ctx) - base : w.deck;
      const from = Math.max(0, st.bridge.length - 12);
      for (let i = st.bridge.length - 1; i >= from; i--) {
        const taken = st.bridge.slice(i);
        // Берём из моста, только если взятое сразу идёт в дело: новая комбинация или подкладка на стол.
        // Карта, которой можно забрать джокера со стола, считается как джокер на руке (она уйдёт на стол).
        const swap = taken.find(c => swapsJoker(c, st.melds));
        const after = swap ? [...hand, ...taken.filter(c => c !== swap), { id: '?swapJ', joker: true, rank: 0, suit: null }] : [...hand, ...taken];
        const usable = swap || bestMelds([...hand, ...taken], { nodeLimit: 1500 }).value > baseMelds || taken.some(c => fitsTable(c, st.melds));
        if (!usable) continue;
        const gain = evaluate(after, ctx) - base - w.bridgeCard * (taken.length - 1) * (0.5 + ctx.risk);
        if (gain > bestGain) { bestGain = gain; bestIdx = i; }
      }
      if (bestIdx >= 0) return E.takeBridge(game, p.id, bestIdx);
    }
    return E.drawDeck(game, p.id, deckRnd);
  }

  if (ctx.opened) swapJokers(game, seat);

  // Комбинации.
  const best = bestMelds(hand);
  let melds = keepOneCard(best.melds, hand.length);
  const total = melds.reduce((a, m) => a + m.value, 0);
  const leftAfter = hand.length - melds.reduce((a, m) => a + m.cards.length, 0);
  const canClose = leftAfter === 1;
  if (melds.length && (ctx.opened || total >= E.openMin(game))) {
    // Гроссмейстер может придержать открытие, если до кантраме рукой подать и соперники далеко.
    const hold = !ctx.opened && !canClose && w.holdKantrame > 0 && leftAfter <= 1 + Math.round(w.holdKantrame) && ctx.risk < 0.4;
    if (!hold) E.meld(game, p.id, toGroups(melds));
  }

  if (st.opened[seat]) {
    layOff(game, seat, { jokers: ctx.risk >= 0.7 || hand.length <= 3 });
    // После выкладок могли появиться новые джокеры на столе или сет дошёл до четырёх карт — ещё одна попытка.
    swapJokers(game, seat);
    const again = bestMelds(hand);
    const more = keepOneCard(again.melds, hand.length);
    if (more.length) tryAct(() => E.meld(game, p.id, toGroups(more)));
  }

  // Сброс: максимизируем оценку оставшейся руки, избегаем подарков соперникам.
  if (hand.length === 1) return E.discard(game, p.id, hand[0].id);
  ctx.melds = st.melds;
  let pick = null;
  let pickScore = -Infinity;
  const justTaken = new Set(st.turnInfo.takenIds || []);
  const allowed = hand.filter(c => !justTaken.has(c.id));
  const scored = [];
  for (const card of allowed.length ? allowed : hand) {
    if (card.joker && hand.some(c => !c.joker)) continue;
    const rest = hand.filter(c => c !== card);
    const s = evaluate(rest, ctx) - w.danger * discardDanger(card, ctx) + 0.001 * handPenalty(card);
    scored.push({ card, rest, s });
    if (s > pickScore) { pickScore = s; pick = card; }
  }
  // Гроссмейстер: просчёт на ход вперёд для лучших вариантов и учёт того, что соперники брали из моста.
  if (level >= 5 && scored.length > 1) {
    const pool = unseenPool(ctx.seen, st, seat);
    pickScore = -Infinity;
    for (const x of scored.sort((a, b) => b.s - a.s).slice(0, 4)) {
      const need = GRANDMASTER.seeHands ? 1.5 * exactNeed(x.card, game, seat) : 0.5 * opponentNeed(x.card, st, seat);
      const s = expectedAfterDraw(x.rest, ctx, pool) - w.danger * discardDanger(x.card, ctx) - w.danger * need;
      if (s > pickScore) { pickScore = s; pick = x.card; }
    }
  }
  return E.discard(game, p.id, (pick || hand[0]).id);
}

/**
 * Один шаг бота: добор либо розыгрыш с обязательным сбросом.
 * rnd — случайность решений бота, deckRnd — перемешивание моста в колоду (для арены их разделяют).
 */
export function botStep(game, seat, rnd = Math.random, deckRnd = rnd) {
  const level = game.players[seat].level || DEFAULT_LEVEL;
  // Непредсказуемые персонажи иногда играют как новичок (Клоун Жужа).
  const wild = styleOf(game.players[seat].persona)?.wild || 0;
  if (wild && level < 4 && rnd() < wild) return simpleStep(game, seat, 1, rnd, deckRnd);
  return level >= 4 ? smartStep(game, seat, level, rnd, deckRnd) : simpleStep(game, seat, level, rnd, deckRnd);
}

export { bestMelds };

/**
 * Оценка каждого возможного сброса с точки зрения игрока (без подглядывания в чужие руки) —
 * для «задачи дня». Возвращает [{ card, s }] от лучшего к худшему.
 */
/**
 * Для бота-тренера: насколько сброс cardId хуже лучшего. Точная оценка — только для сыгранной карты
 * и трёх лучших по быстрой прикидке (без перебора следующего добора): в 3–4 раза дешевле полного discardScores.
 */
export function coachCheck(game, seat, cardId) {
  const st = game.state;
  const hand = st.hands[seat];
  const w = TRAINED[game.players.filter(x => !x.out).length <= 2 ? 'duel' : 'table'];
  const ctx = { w, opened: st.opened[seat], melds: st.melds, seen: visibleCounts(st, seat), risk: endRisk(game, seat) };
  const options = hand.filter(card => !(card.joker && hand.some(c => !c.joker)));
  if (options.length < 2) return null;
  const extra = card => w.danger * discardDanger(card, ctx) + w.danger * 0.5 * opponentNeed(card, st, seat);
  const rough = options.map(card => ({ card, s: evaluate(hand.filter(c => c !== card), ctx) - extra(card) })).sort((a, b) => b.s - a.s);
  const pick = [...new Set([...rough.slice(0, 3).map(x => x.card), ...options.filter(c => c.id === cardId)])];
  const pool = unseenPool(ctx.seen, st, seat);
  const exact = pick.map(card => ({ card, s: expectedAfterDraw(hand.filter(c => c !== card), ctx, pool) - extra(card) })).sort((a, b) => b.s - a.s);
  const mine = exact.find(x => x.card.id === cardId);
  return mine ? { best: exact[0], mine } : null;
}

export function discardScores(game, seat, override = null) {
  const st = game.state;
  const hand = st.hands[seat];
  const base = TRAINED[game.players.filter(x => !x.out).length <= 2 ? 'duel' : 'table'];
  const w = override ? { ...base, ...override } : base; // override — веса, которые подбирает обучение «Создателя»
  const ctx = { w, opened: st.opened[seat], melds: st.melds, seen: visibleCounts(st, seat), risk: endRisk(game, seat) };
  const pool = unseenPool(ctx.seen, st, seat);
  const out = [];
  for (const card of hand) {
    if (card.joker && hand.some(c => !c.joker)) continue;
    const rest = hand.filter(c => c !== card);
    const s = expectedAfterDraw(rest, ctx, pool) - w.danger * discardDanger(card, ctx) - w.danger * 0.5 * opponentNeed(card, st, seat);
    out.push({ card, s });
  }
  return out.sort((a, b) => b.s - a.s);
}
