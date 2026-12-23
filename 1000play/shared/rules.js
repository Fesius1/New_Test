// Правила комбинаций «Тысячи Благого». Общий модуль: работает и на сервере, и в браузере.
// Карта: { id, suit: 'S'|'H'|'D'|'C'|null, rank: 1..13 (1 — туз), joker: bool, color?: 'black'|'red' }.

export const OPEN_MIN = 30;          // минимум очков для открытия
export const TARGET = 1000;          // партия до
export const WIN_BONUS = 30;         // бонус за закрытие раунда
export const KANTRAME_MULT = 2;      // кантраме — всё выложено за один ход
export const JOKER_PENALTY = 30;     // джокер на руках
export const MAX_JOKERS_IN_MELD = 4; // без отдельного лимита: в колоде всего 4 джокера
export const MAX_SEQ = 30;           // длина последовательности
export const MAX_SET = 4;            // сет — не больше четырёх мастей
export const MAX_RESHUFFLES = 3;     // колода пересобралась из моста столько раз — раунд без победителя (иначе стол может зависнуть)

export const SUITS = ['S', 'H', 'D', 'C'];
const RANK_NAMES = { 1: 'A', 11: 'J', 12: 'Q', 13: 'K' };
const SUIT_SIGNS = { S: '♠', H: '♥', D: '♦', C: '♣' };

export const rankName = r => RANK_NAMES[r] || String(r);
export const cardLabel = c => (c.joker ? 'джокер' : rankName(c.rank) + SUIT_SIGNS[c.suit]);
export const cyc = r => ((((r - 1) % 13) + 13) % 13) + 1;

/** Стоимость карты номинала r на столе. */
export function rankValue(r, aceSet = false) {
  if (r === 1) return aceSet ? 25 : 10;
  return r <= 9 ? 5 : 10;
}

/** Штраф за карту, оставшуюся на руках. */
export const handPenalty = c => (c.joker ? JOKER_PENALTY : rankValue(c.rank));

/** Стоимость слотов выкладки (джокер стоит как заменяемая карта). */
export function slotsValue(type, slots) {
  const aceSet = type === 'set' && slots[0]?.as === 1;
  return slots.reduce((sum, s) => sum + rankValue(s.as, aceSet), 0);
}

const fail = error => ({ ok: false, error });

/**
 * Проверка выкладки в заданном порядке.
 * type: 'set' | 'seq'. Для последовательности порядок карт важен (по возрастанию, с переходом через туза),
 * джокеры занимают позиции пропущенных карт.
 * Возвращает { ok:true, type, slots:[{card, as}], value } или { ok:false, error }.
 */
export function validateMeld(type, cards) {
  if (!Array.isArray(cards) || cards.length < 3) return fail('Комбинация — минимум 3 карты');
  if (new Set(cards.map(c => c.id)).size !== cards.length) return fail('Карты повторяются');
  const jokers = cards.filter(c => c.joker).length;
  const nat = cards.filter(c => !c.joker);
  if (jokers > MAX_JOKERS_IN_MELD) return fail(`В одной выкладке не больше ${MAX_JOKERS_IN_MELD} джокеров`);
  if (nat.length === 0) return fail('Нужна хотя бы одна обычная карта');

  let slots;
  if (type === 'set') {
    const r = nat[0].rank;
    if (!nat.every(c => c.rank === r)) return fail('В сете все карты одного достоинства');
    if (new Set(nat.map(c => c.suit)).size !== nat.length) return fail('В сете масти не повторяются');
    if (cards.length > MAX_SET) return fail(`В сете не больше ${MAX_SET} карт`);
    slots = cards.map(card => ({ card, as: r }));
  } else if (type === 'seq') {
    const suit = nat[0].suit;
    if (!nat.every(c => c.suit === suit)) return fail('В последовательности все карты одной масти');
    if (cards.length > MAX_SEQ) return fail(`Последовательность не длиннее ${MAX_SEQ} карт`);
    const k = cards.findIndex(c => !c.joker);
    const base = cards[k].rank;
    slots = cards.map((card, i) => ({ card, as: cyc(base + i - k) }));
    if (slots.some(s => !s.card.joker && s.card.rank !== s.as)) return fail('Карты последовательности должны идти подряд');
  } else {
    return fail('Неизвестный тип комбинации');
  }
  return { ok: true, type, slots, value: slotsValue(type, slots) };
}

/**
 * Все допустимые варианты выкладки набора карт (для подсказок интерфейсу и ботов).
 * Возвращает [{ type, cards (упорядочены), value, label }], сначала варианты без джокеров по краям.
 */
export function arrangements(cards) {
  const out = [];
  const seen = new Set();
  const push = (type, ordered) => {
    const r = validateMeld(type, ordered);
    if (!r.ok) return;
    const key = type + ':' + r.slots.map(s => s.as).join(',');
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ type, cards: ordered, value: r.value, slots: r.slots });
  };
  const jokers = cards.filter(c => c.joker);
  const nat = cards.filter(c => !c.joker);
  if (nat.length === 0) return out;

  push('set', [...nat, ...jokers]);

  if (nat.every(c => c.suit === nat[0].suit)) {
    const n = cards.length;
    const need = new Map();
    for (const c of nat) need.set(c.rank, [...(need.get(c.rank) || []), c]);
    const candidates = [];
    for (let s = 1; s <= 13; s++) {
      const slotRanks = Array.from({ length: n }, (_, i) => cyc(s + i));
      const pools = new Map([...need].map(([r, list]) => [r, [...list]]));
      const js = [...jokers];
      const ordered = slotRanks.map(r => pools.get(r)?.shift() || js.shift());
      if (ordered.some(c => !c) || [...pools.values()].some(p => p.length)) continue;
      candidates.push(ordered);
    }
    // Сначала варианты, где крайние карты — обычные (джокеры внутри или в конце).
    const edgeJokers = o => (o[0].joker ? 2 : 0) + (o[o.length - 1].joker ? 1 : 0);
    candidates.sort((a, b) => edgeJokers(a) - edgeJokers(b));
    for (const o of candidates) push('seq', o);
  }
  return out;
}

/**
 * План дополнения выкладки картами: куда класть (в начало — low, в конец — high).
 * jokerEnd — куда предпочтительно ставить джокеры в последовательности ('high' | 'low').
 * Возвращает { ok, low, high } (массивы карт в порядке выкладки) или { ok:false, error }.
 */
export function planExtension(meld, cards, jokerEnd = 'high') {
  const current = meld.slots.map(s => s.card);
  if (meld.type === 'set') {
    const r = validateMeld('set', [...current, ...cards]);
    return r.ok ? { ok: true, low: [], high: cards } : r;
  }
  const first = meld.slots[0].as;
  const last = meld.slots[meld.slots.length - 1].as;
  const suit = current.find(c => !c.joker).suit;
  const nat = cards.filter(c => !c.joker);
  const jokers = cards.filter(c => c.joker);
  if (nat.some(c => c.suit !== suit)) return fail('В последовательности все карты одной масти');

  // Жадно наращиваем вверх, затем вниз; джокер ставим, только если за ним есть нужная карта
  // или если джокеры остались в конце (тогда — на предпочтительный край).
  const tryBuild = (order) => {
    const pool = [...nat];
    const js = [...jokers];
    const ends = { high: [], low: [] };
    const edge = { high: last, low: first };
    for (const end of order) {
      const step = end === 'high' ? 1 : -1;
      for (;;) {
        const want = cyc(edge[end] + step);
        const i = pool.findIndex(c => c.rank === want);
        if (i >= 0) { ends[end].push(pool.splice(i, 1)[0]); edge[end] = want; continue; }
        // Дыра закрывается джокером, если следующая карта есть в наборе.
        const after = cyc(edge[end] + 2 * step);
        if (js.length && pool.some(c => c.rank === after)) { ends[end].push(js.shift()); edge[end] = want; continue; }
        break;
      }
    }
    if (pool.length) return null;
    ends[jokerEnd].push(...js);
    const low = ends.low.reverse();
    const r = validateMeld('seq', [...low, ...current, ...ends.high]);
    return r.ok ? { ok: true, low, high: ends.high } : null;
  };
  return tryBuild(['high', 'low']) || tryBuild(['low', 'high']) || fail('Эти карты не продолжают последовательность');
}

/**
 * Можно ли заменить джокера в выкладке этой картой.
 * В сете замена — только когда сет полон (4 карты): пока есть место, подходящая карта добавляется в сет
 * (6-6-джокер + 6 → 6-6-6-джокер), и лишь следующая шестёрка забирает джокера.
 */
export function canSwapJoker(meld, jokerId, card) {
  const slot = meld.slots.find(s => s.card.id === jokerId && s.card.joker);
  if (!slot) return fail('В выкладке нет такого джокера');
  if (card.joker) return fail('Джокера меняют на обычную карту');
  if (card.rank !== slot.as) return fail('Карта должна совпадать с той, которую изображает джокер');
  const nat = meld.slots.map(s => s.card).filter(c => !c.joker);
  if (meld.type === 'seq' && card.suit !== nat[0].suit) return fail('Масть должна совпадать с последовательностью');
  if (meld.type === 'set' && nat.some(c => c.suit === card.suit)) return fail('Такая масть уже есть в сете');
  if (meld.type === 'set' && meld.slots.length < MAX_SET) return fail('Пока в сете есть место, карта добавляется в сет; джокера можно забрать, когда в сете 4 карты');
  return { ok: true };
}
