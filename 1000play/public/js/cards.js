// Отрисовка карт по выбранной колоде (папка с картинками + deck.json) и рубашке.
const state = { decks: [], backs: [], tables: [], deck: null, back: null };

export function setCatalog({ decks, backs, tables = [] }) {
  state.decks = decks;
  state.backs = backs;
  state.tables = tables;
}

export function applySettings({ deck, back, table }) {
  state.deck = state.decks.find(d => d.id === deck) || state.decks[0];
  state.back = state.backs.find(b => b.id === back) || state.backs[0];
  const root = document.documentElement.style;
  root.setProperty('--back-image', `url("${backUrl(state.back?.id)}")`);
  root.setProperty('--card-aspect', state.deck?.aspect || 1.452); // пропорции карт выбранной колоды
  const t = state.tables.find(x => x.id === table) || state.tables[0];
  if (t) {
    root.setProperty('--table-image', `url("/tables/${t.file}")`);
    root.setProperty('--table-dim', t.dim ?? 0.2);
  }
}

export const backUrl = id => {
  const b = state.backs.find(x => x.id === id) || state.backs[0];
  return b ? `/backs/${b.file}` : '';
};

const faceKey = c => (c.joker ? (c.color === 'red' ? 'JOKER_RED' : 'JOKER_BLACK') : c.suit + c.rank);

export function faceUrl(card, deckId) {
  const deck = (deckId && state.decks.find(d => d.id === deckId)) || state.deck;
  return `/decks/${deck.id}/${deck.faces[faceKey(card)]}`;
}

const SUIT = { S: '♠', H: '♥', D: '♦', C: '♣' };
const RANK = { 1: 'A', 11: 'J', 12: 'Q', 13: 'K' };
export const label = c => (c.joker ? 'Джокер' : (RANK[c.rank] || c.rank) + SUIT[c.suit]);

/** Обозначение достоинства в выбранной колоде (в русской: Т, В, Д, К). */
export const rankLabel = r => state.deck?.ranks?.[r] || RANK[r] || String(r);

/** Лицевая сторона карты. opts.as — номинал, который изображает джокер на столе. */
export function cardEl(card, { as, deckId } = {}) {
  const el = document.createElement('div');
  el.className = 'card';
  el.dataset.id = card.id;
  const img = document.createElement('img');
  const url = faceUrl(card, deckId);
  img.src = url;
  img.alt = label(card);
  img.draggable = false;
  // Картинка не загрузилась (обрыв связи, перезапуск сервера) — пробуем ещё раз, а не вышло — рисуем карту сами.
  img.onerror = () => {
    const n = Number(img.dataset.retry || 0);
    if (n < 2) { img.dataset.retry = n + 1; setTimeout(() => { img.src = `${url}${url.includes('?') ? '&' : '?'}r=${Date.now()}`; }, 700 * (n + 1)); return; }
    img.onerror = null;
    el.classList.add('text-face', card.joker ? 'joker' : (card.suit === 'H' || card.suit === 'D') ? 'red' : 'black');
    img.replaceWith(Object.assign(document.createElement('span'), { className: 'tf', textContent: card.joker ? '★' : label(card) }));
  };
  el.appendChild(img);
  if (card.joker && as) {
    const t = document.createElement('span');
    t.className = 'as';
    const deck = (deckId && state.decks.find(d => d.id === deckId)) || state.deck;
    t.textContent = deck?.ranks?.[as] || RANK[as] || String(as);
    el.appendChild(t);
  }
  return el;
}

export function backEl(backId) {
  const el = document.createElement('div');
  el.className = 'card back';
  el.style.backgroundImage = `url("${backUrl(backId || state.back?.id)}")`;
  return el;
}

const SUIT_ORDER = { S: 0, H: 1, C: 2, D: 3 };
export function sortHand(cards, mode) {
  const r = c => (c.joker ? 99 : c.rank === 1 ? 14 : c.rank);
  const s = c => (c.joker ? 9 : SUIT_ORDER[c.suit]);
  if (mode !== 'rank') return [...cards].sort((a, b) => s(a) - s(b) || r(a) - r(b));

  // По достоинству, но карты одного достоинства ставятся так, чтобы соседние карты одной масти
  // оказались рядом: 3♦ 7♣ 7♦ 8♣ → 3♦ 7♦ 7♣ 8♣ (видно последовательности).
  const groups = [];
  for (const c of [...cards].sort((a, b) => r(a) - r(b) || s(a) - s(b))) {
    const g = groups[groups.length - 1];
    if (g && r(g[0]) === r(c)) g.push(c); else groups.push([c]);
  }
  const out = [];
  groups.forEach((g, i) => {
    const prev = out[out.length - 1];
    const next = groups[i + 1];
    const nextSuits = next && r(next[0]) === r(g[0]) + 1 ? new Set(next.map(c => c.suit)) : new Set();
    const linksPrev = c => prev && !c.joker && c.suit === prev.suit && r(c) === r(prev) + 1;
    const weight = c => (linksPrev(c) ? 0 : nextSuits.has(c.suit) ? 2 : 1);
    out.push(...[...g].sort((a, b) => weight(a) - weight(b) || s(a) - s(b)));
  });
  return out;
}
