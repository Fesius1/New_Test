// Страница правил: пошаговая тестовая партия на мини-столе.
import { setCatalog, applySettings, cardEl, backEl } from './cards.js';
import { STEPS, parseCard } from './tutorial.js';

const $ = id => document.getElementById(id);
const fetchJson = url => fetch(url).then(r => r.json());

async function init() {
  const [deck, backs, tables] = await Promise.all([
    fetchJson('/decks/mine/deck.json'), fetchJson('/backs/backs.json'), fetchJson('/tables/tables.json'),
  ]);
  setCatalog({ decks: [{ id: 'mine', ...deck }], backs, tables });
  applySettings({ deck: 'mine', back: 'mine', table: 'felt-green' });

  const dots = $('tDots');
  STEPS.forEach((s, i) => {
    const b = document.createElement('button');
    b.className = 'dot' + (s.aside ? ' aside' : '');
    b.title = `${i + 1}. ${s.title}`;
    b.onclick = () => show(i);
    dots.appendChild(b);
  });
  $('tPrev').onclick = () => show(cur - 1);
  $('tNext').onclick = () => show(cur + 1);
  document.addEventListener('keydown', e => {
    if (e.key === 'ArrowRight') show(cur + 1);
    if (e.key === 'ArrowLeft') show(cur - 1);
  });
  show(0);
}

let cur = 0;

function cardsRow(codes, { small = false, fresh = false, closed = false, newCards = [] } = {}) {
  const row = document.createElement('div');
  row.className = 't-cards' + (small ? ' small' : '');
  for (const code of codes) {
    const c = parseCard(code);
    const el = closed ? backEl() : cardEl(c, { as: c.joker ? c.as : null });
    if (fresh) el.classList.add('fresh');
    if (newCards.includes(code)) el.classList.add('new');
    row.appendChild(el);
  }
  return row;
}

function meldEl(m) {
  const el = document.createElement('div');
  el.className = 'meld' + (m.fresh ? ' fresh' : '') + (m.closed ? ' closed' : '');
  el.appendChild(cardsRow(m.cards));
  const pts = document.createElement('span');
  pts.className = 'pts';
  pts.textContent = m.value;
  el.appendChild(pts);
  if (m.label || m.closed) {
    const cap = document.createElement('div');
    cap.className = 'meld-cap';
    cap.textContent = m.label || 'закрыт → в стопку';
    el.appendChild(cap);
  }
  return el;
}

function illustration(kind) {
  const box = document.createElement('div');
  box.className = 't-illu';
  if (kind === 'kantrame') {
    box.append(cardsRow(['9S', '10S', 'JS', 'QS']), arrow('+'), cardsRow(['5H', '5C', '5D']), arrow('сброс'), cardsRow(['2D']));
    const big = document.createElement('div');
    big.className = 'big';
    big.textContent = '(60 + 30) × 2 = 180';
    box.appendChild(big);
  } else if (kind === 'reshuffle') {
    const pile = document.createElement('div');
    pile.className = 't-cards';
    for (let i = 0; i < 5; i++) pile.appendChild(backEl());
    box.append(cardsRow(['3C', '8H', 'QS', '5D', 'KC']), arrow('перемешать (кроме последней)'), pile, arrow('3 раза → раунд без победителя'));
  } else if (kind === 'finish') {
    const table = document.createElement('table');
    table.className = 'grid';
    table.innerHTML = '<tr><th>Раунд</th><th>Вы</th><th>Борис</th></tr><tr><td>1</td><td>105</td><td>−15</td></tr><tr><td>…</td><td>…</td><td>…</td></tr><tr><td>9</td><td><b>1 020</b> 🏆</td><td>870</td></tr>';
    box.appendChild(table);
  }
  return box;
}

function arrow(text) {
  const a = document.createElement('span');
  a.className = 't-arrow';
  a.textContent = text;
  return a;
}

function show(i) {
  cur = Math.max(0, Math.min(STEPS.length - 1, i));
  const s = STEPS[cur];
  $('tStep').textContent = `Шаг ${cur + 1} из ${STEPS.length}`;
  $('tTitle').textContent = s.title;
  $('tText').textContent = s.text;
  $('tPrev').disabled = cur === 0;
  $('tNext').textContent = cur === STEPS.length - 1 ? 'Сначала ↺' : 'Далее →';
  if (cur === STEPS.length - 1) $('tNext').onclick = () => show(0); else $('tNext').onclick = () => show(cur + 1);
  [...$('tDots').children].forEach((d, k) => d.classList.toggle('active', k === cur));

  const board = $('tBoard');
  board.replaceChildren();
  board.classList.toggle('aside', !!s.aside);

  if (s.score) {
    const table = document.createElement('table');
    table.className = 'grid score';
    table.innerHTML = '<tr><th>Игрок</th><th>Стол</th><th>Рука</th><th>Бонус</th><th>Итого</th></tr>' +
      s.score.map(r => `<tr><td>${r.who}</td><td>${r.table}</td><td>${r.hand}</td><td>${r.bonus}</td><td><b>${r.total > 0 ? '+' : ''}${r.total}</b></td></tr>`).join('');
    board.appendChild(table);
    return;
  }
  if (s.illustration) { board.appendChild(illustration(s.illustration)); return; }

  // Соперник, колода и мост.
  const top = document.createElement('div');
  top.className = 't-top';
  const opp = document.createElement('div');
  opp.className = 'opp' + (s.title.includes('Бориса') || s.title.includes('Борис ') ? ' turn' : '');
  opp.innerHTML = `<div class="name">Борис</div><div class="meta"><span>🂠 ${s.boris}</span></div>`;
  const deck = document.createElement('div');
  deck.className = 't-deck';
  deck.appendChild(backEl());
  const bridge = document.createElement('div');
  bridge.className = 't-bridge';
  bridge.innerHTML = '<div class="zone-label">Мост</div>';
  bridge.appendChild(s.bridge.length ? cardsRow(s.bridge, { small: true }) : Object.assign(document.createElement('span'), { className: 'muted small', textContent: 'пусто' }));
  top.append(opp, deck, bridge);
  board.appendChild(top);

  // Выкладки: открытые по игрокам, закрытые — в стопке.
  const melds = document.createElement('div');
  melds.className = 't-melds';
  const closed = s.melds.filter(m => m.closed && !s.aside);
  if (closed.length) {
    const pile = document.createElement('div');
    pile.className = 'closed-pile';
    const st = document.createElement('div');
    st.className = 'stack';
    closed.forEach(() => st.appendChild(backEl()));
    pile.append(st, Object.assign(document.createElement('span'), { className: 'muted small', textContent: `Закрытые сеты: ${closed.length}` }));
    melds.appendChild(pile);
  }
  for (const owner of ['boris', 'you']) {
    const list = s.melds.filter(m => m.owner === owner && (!m.closed || s.aside));
    if (!list.length) continue;
    const row = document.createElement('div');
    row.className = 'meld-row';
    row.appendChild(Object.assign(document.createElement('div'), { className: 'meld-owner', textContent: owner === 'you' ? 'Ваши выкладки' : 'Борис' }));
    list.forEach(m => row.appendChild(meldEl(m)));
    melds.appendChild(row);
  }
  // Только что закрытые сеты в основной партии показываем крупно один раз.
  const justClosed = s.melds.filter(m => m.closed && m.fresh !== false && !s.aside && isNewClosed(m));
  justClosed.forEach(m => {
    const row = document.createElement('div');
    row.className = 'meld-row';
    row.appendChild(Object.assign(document.createElement('div'), { className: 'meld-owner', textContent: 'Собран полный сет — закрывается' }));
    row.appendChild(meldEl({ ...m, label: 'очки остаются, карты — в стопку' }));
    melds.appendChild(row);
  });
  board.appendChild(melds);

  const hand = document.createElement('div');
  hand.className = 't-hand';
  hand.appendChild(Object.assign(document.createElement('div'), { className: 'meld-owner', textContent: s.hand.length ? 'Ваша рука' : 'Ваша рука пуста' }));
  if (s.hand.length) hand.appendChild(cardsRow(s.hand, { newCards: s.newCards || [] }));
  board.appendChild(hand);
}

/** Сет закрылся именно на этом шаге (на предыдущем его не было закрытым). */
function isNewClosed(m) {
  const prev = STEPS[cur - 1];
  const key = m.cards.join();
  return !prev || !prev.melds.some(x => x.closed && x.cards.join() === key);
}

init();
