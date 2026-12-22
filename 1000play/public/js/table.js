// Игровой стол: отрисовка состояния с сервера и действия игрока.
import { arrangements, planExtension, canSwapJoker } from '/shared/rules.js';
import { bestMelds } from '/shared/analysis.js';
import { cardEl, backEl, sortHand, label, rankLabel } from './cards.js';
import { play } from './sound.js';
import { ask } from './dialog.js';
import { playerHtml, botFlair, goldTicketUrl } from './flair.js';
import { celebrate } from './effects.js';
import { showCutWheel, closeCutWheel } from './wheel.js';

const $ = id => document.getElementById(id);

/** Ключ карты в альбоме золотых карт: «S1» … «C13», джокеры «JB»/«JR». */
export const albumKey = c => (c.joker ? (c.color === 'red' ? 'JR' : 'JB') : c.suit + c.rank);

export function createTable({ emit, toast, openModal, levels, album = () => ({}), gestures = () => true, api }) {
  /** Золотая карта этой раздачи: взята из колоды, светится везде — в руке, на мосту и в выкладках. */
  const isGold = c => (st()?.goldTaken || []).includes(c.id);
  const ui = {
    room: null,
    g: null,
    seat: -1,
    sort: localStorage.getItem('sort') || 'suit',
    selected: new Set(),
    staging: [],          // [{ ids: [], variant: 0 }]
    lastTurn: null,
    lastRound: null,
    lastResultShown: null,
    lastHandIds: null,
    lastClosed: null,
    bubbles: new Map(),    // имя бота → { text, until } — реплика облачком над местом
    chatSeenAt: Date.now(),
    newIds: new Set(),     // только что взятые карты — подсвечиваются
  };

  const st = () => ui.g?.state;
  const openMin = () => st()?.openMin || 30;
  const me = () => ui.g?.players[ui.seat];
  const myHand = () => me()?.hand || [];
  const myTurn = () => st() && !st().roundOver && st().turn === ui.seat;
  const cardById = id => myHand().find(c => c.id === id);
  const stagedIds = () => new Set(ui.staging.flatMap(g => g.ids));

  // ---------- действия ----------
  async function act(event, payload) {
    const r = await emit(event, payload);
    if (!r.ok) { toast(r.error); play('error'); }
    return r;
  }

  // Отклик сразу, не дожидаясь сервера (из далёких стран ответ идёт ~0,2–0,3 с): звук и движение — мгновенно.
  const draw = () => {
    play('card');
    $('deck').classList.add('pending');
    return act('draw').finally(() => $('deck').classList.remove('pending'));
  };
  const takeBridge = index => act('takeBridge', { index }).then(r => r.ok && play('deal'));

  async function discard(id) {
    // Черновые комбинации выкладываются сами перед сбросом — отдельной кнопки не нужно.
    // Маленькие (меньше нужного на открытие) или недоделанные черновики не мешают сбросу: остаются скрытыми у вас.
    if (ui.staging.length) {
      removeFromStaging([id]);
      if (ui.staging.length && readyToMeld() && !(await submitStaging())) return;
    }
    play('card');
    const el = document.querySelector(`#hand .card[data-id="${CSS.escape(id)}"]`);
    el?.classList.add('leaving');
    const r = await act('discard', { cardId: id });
    if (r.ok) ui.selected.delete(id);
    else el?.classList.remove('leaving');
  }

  /** Черновики готовы стать публичными: все допустимы и (если ещё не открыт) набирают на открытие. */
  function readyToMeld() {
    const groups = ui.staging.map(stagedChoice);
    if (groups.some(g => !g)) return false;
    return me().opened || groups.reduce((a, g) => a + g.value, 0) >= openMin();
  }

  async function submitStaging() {
    const groups = ui.staging.map(stagedChoice);
    if (groups.some(g => !g)) { toast('Есть недопустимая комбинация — поправьте её или верните карты в руку'); return false; }
    const total = groups.reduce((a, g) => a + g.value, 0);
    if (!me().opened && total < openMin()) { toast(`Для открытия нужно ${openMin()}+ очков, сейчас ${total}. Добавьте комбинацию или верните карты в руку`); return false; }
    const r = await act('meld', { groups: groups.map(g => ({ type: g.type, cards: g.cards.map(c => c.id) })) });
    if (r.ok) { ui.staging = []; ui.selected.clear(); play('meld'); render(); }
    return !!r.ok;
  }
  /** Можно ли добавить карту к черновой комбинации (получится допустимая выкладка). */
  const fitsGroup = (group, card) => arrangements([...group.ids.map(cardById).filter(Boolean), card]).length > 0;

  async function addToMeld(meldId, ids, jokerEnd) {
    const meld = st().melds.find(m => m.id === meldId);
    const cards = ids.map(cardById);
    const plan = planExtension(meld, cards, jokerEnd);
    if (!plan.ok) { toast(plan.error); play('error'); return; }
    const r = await act('addToMeld', { meldId, low: plan.low.map(c => c.id), high: plan.high.map(c => c.id) });
    if (r.ok) { removeFromStaging(ids); ids.forEach(id => ui.selected.delete(id)); play('meld'); }
  }

  async function swapJoker(meldId, jokerId, cardId) {
    const r = await act('swapJoker', { meldId, jokerId, cardId });
    if (r.ok) { removeFromStaging([cardId]); ui.selected.delete(cardId); play('meld'); }
  }

  // ---------- набор комбинаций ----------
  function stagedChoice(group) {
    const cards = group.ids.map(cardById).filter(Boolean);
    const opts = arrangements(cards);
    return opts.length ? opts[group.variant % opts.length] : null;
  }

  function removeFromStaging(ids) {
    const set = new Set(ids);
    ui.staging.forEach(g => { g.ids = g.ids.filter(id => !set.has(id)); g.variant = 0; });
    ui.staging = ui.staging.filter(g => g.ids.length);
  }

  function stage(ids, groupIndex) {
    removeFromStaging(ids);
    if (groupIndex == null || !ui.staging[groupIndex]) ui.staging.push({ ids: [...ids], variant: 0 });
    else { ui.staging[groupIndex].ids.push(...ids); ui.staging[groupIndex].variant = 0; }
    ids.forEach(id => ui.selected.delete(id));
    render();
  }

  // ---------- перетаскивание (мышь и палец) ----------
  let drag = null;

  function startPress(e, ids, source) {
    if (e.button > 0) return;
    drag = { ids, source, x: e.clientX, y: e.clientY, t0: Date.now(), active: false, ghost: null, target: null, el: e.currentTarget };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  }

  function dropTargetAt(x, y) {
    const el = document.elementFromPoint(x, y);
    const zone = el?.closest('[data-drop]');
    if (!zone) return null;
    const rect = zone.getBoundingClientRect();
    return { el: zone, kind: zone.dataset.drop, side: x < rect.left + rect.width / 2 ? 'low' : 'high' };
  }

  function onMove(e) {
    if (!drag) return;
    if (!drag.active) {
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 8) return;
      drag.active = true;
      drag.ghost = document.createElement('div');
      drag.ghost.className = 'drag-ghost';
      drag.ids.map(cardById).filter(Boolean).forEach(c => drag.ghost.appendChild(cardEl(c)));
      document.body.appendChild(drag.ghost);
      drag.ids.forEach(id => document.querySelectorAll(`.me [data-id="${id}"]`).forEach(n => n.classList.add('dragging')));
    }
    drag.ghost.style.left = e.clientX + 'px';
    drag.ghost.style.top = e.clientY + 'px';
    const t = dropTargetAt(e.clientX, e.clientY);
    if (drag.target?.el !== t?.el) {
      drag.target?.el.classList.remove('drop');
      t?.el.classList.add('drop');
    }
    drag.target = t;
  }

  function onUp(e) {
    if (!drag) return;
    const d = drag;
    drag = null;
    d.ghost?.remove();
    d.target?.el.classList.remove('drop');
    document.querySelectorAll('.dragging').forEach(n => n.classList.remove('dragging'));
    if (!d.active) return onTap(d);
    const t = dropTargetAt(e.clientX, e.clientY);
    // Жест: быстро смахнуть одну карту вверх — сбросить её в мост.
    const flick = gestures() && d.source === 'hand' && d.ids.length === 1 && d.y - e.clientY > 70 && Date.now() - d.t0 < 450;
    if (flick && (!t || t.kind === 'hand') && myTurn() && st().phase === 'play') return discard(d.ids[0]);
    if (t) onDrop(d, t);
    else render();
  }
  let lastTap = { id: null, t: 0 };

  function onTap(d) {
    const [id] = d.ids;
    if (d.source === 'stage') { removeFromStaging([id]); render(); return; }
    // Жест: двойной тап по карте — выбранные карты (вместе с этой) уходят в новую комбинацию.
    if (gestures() && d.source === 'hand' && lastTap.id === id && Date.now() - lastTap.t < 380) {
      lastTap = { id: null, t: 0 };
      ui.selected.add(id);
      return stage([...ui.selected], null);
    }
    lastTap = { id, t: Date.now() };
    if (ui.selected.has(id)) { ui.selected.delete(id); return render(); }
    // В свой ход карта, которая продолжает черновую комбинацию, сразу уходит в неё.
    // Черновики можно собирать и перекладывать и в чужой ход — на стол они попадут в конце вашего хода.
    const canPlayNow = !st().roundOver && !ui.g.finished;
    const card = cardById(id);
    const gi = canPlayNow && d.source === 'hand' && !ui.selected.size ? ui.staging.findIndex(g => fitsGroup(g, card)) : -1;
    if (gi >= 0) return stage([id], gi);
    ui.selected.add(id);
    // Выбранные карты сложились в комбинацию — сразу на стол (черновиком до конца хода).
    if (canPlayNow && ui.selected.size >= 3 && arrangements([...ui.selected].map(cardById)).length) return stage([...ui.selected], null);
    render();
  }

  function onDrop(d, t) {
    const [kind, arg, arg2] = t.kind.split(':');
    if (!['hand', 'stage', 'stage-new'].includes(kind) && !(myTurn() && st().phase === 'play')) {
      toast('Это можно в свой ход. Сейчас можно собирать свои черновые комбинации');
      return render();
    }
    switch (kind) {
      case 'hand': if (d.source === 'stage') removeFromStaging(d.ids); render(); return;
      case 'stage-new': return stage(d.ids, null);
      case 'stage': return stage(d.ids, Number(arg));
      case 'bridge':
        if (d.ids.length !== 1) { toast('Сбросить можно только одну карту'); return render(); }
        return discard(d.ids[0]);
      case 'joker': {
        const meld = st().melds.find(m => m.id === Number(arg));
        if (d.ids.length === 1 && meld && canSwapJoker(meld, arg2, cardById(d.ids[0])).ok) return swapJoker(meld.id, arg2, d.ids[0]);
        return addToMeld(Number(arg), d.ids, t.side);
      }
      case 'meld': return addToMeld(Number(arg), d.ids, t.side);
      default: render();
    }
  }

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', () => { if (drag) { drag.ghost?.remove(); drag = null; render(); } });

  /** Карты, которые тащим: выделенные (если взяли выделенную) либо одну. */
  const dragIds = id => (ui.selected.has(id) ? [...ui.selected] : [id]);

  // ---------- отрисовка ----------
  const phone = () => window.matchMedia('(max-width: 760px)').matches;

  /**
   * Места соперников вокруг стола по часовой стрелке от меня: сначала слева (снизу вверх), потом сверху
   * (слева направо), потом справа (сверху вниз). 1 соперник — сверху, 2 — слева и справа, 3 — слева, сверху, справа…
   */
  function seatPlan(k) {
    const side = k >= 6 ? 2 : k >= 2 ? 1 : 0;
    return { left: side, top: k - 2 * side, right: side };
  }

  function seatEl(i) {
    const g = ui.g, p = g.players[i], s = st();
    const el = document.createElement('section');
    const turn = !s.roundOver && s.turn === i;
    el.className = 'seat' + (turn ? ' lit' : '') + (p.out ? ' out' : '');
    el.dataset.seat = i;
    const offlineIds = new Set(ui.room.members.filter(m => !m.online).map(m => m.id));
    const offline = !p.bot && offlineIds.has(p.id);
    const level = p.bot ? levels().find(l => l.level === p.level)?.name || 'бот' : '';
    el.innerHTML = `<header class="seat-head">
        ${playerHtml(p.name, p.bot ? botFlair(ui.room.members.find(m => m.id === p.id)?.persona) : ui.room.flair?.[p.id], 'm')}
        <span class="seat-score" title="Очки в партии">${p.total}</span>
      </header>
      <div class="seat-meta">
        <span class="hand-count" title="Карт на руках"><i class="mini-back"></i>${p.cards}</span>
        ${p.opened ? '<span class="tag on">открыт</span>' : ''}
        ${p.bot ? `<span class="tag bot">${esc(level)}</span>` : ''}
        ${offline ? '<span class="tag off">не в сети</span>' : ''}${p.out ? '<span class="tag">выбыл</span>' : ''}
        ${i === g.dealer ? '<span class="tag">сдаёт</span>' : ''}${g.teams ? `<span class="tag team team-${g.teams.findIndex(t => t.seats.includes(i)) + 1}">команда ${g.teams.findIndex(t => t.seats.includes(i)) + 1}</span>` : ''}
        ${ui.room.chances ? `<span class="tag on" title="Шанс на победу в партии (оценка)">шанс ${Math.round((ui.room.chances[i] || 0) * 100)}%</span>` : ''}
      </div>
      <div class="seat-melds"></div>`;
    const bubble = ui.bubbles.get(p.name);
    if (bubble && bubble.until > Date.now()) {
      const b = document.createElement('div');
      b.className = 'bubble';
      b.textContent = bubble.text;
      el.appendChild(b);
    }
    fillMelds(el.querySelector('.seat-melds'), i);
    if (offline && !p.out && ui.room.manager && !g.finished) {
      const a = document.createElement('div');
      a.className = 'seat-actions';
      const lvl = document.createElement('select');
      lvl.innerHTML = levels().map(l => `<option value="${l.level}" ${l.level === 3 ? 'selected' : ''}>${esc(l.name)}</option>`).join('');
      lvl.title = 'Уровень бота';
      const b1 = document.createElement('button'); b1.textContent = 'Заменить ботом';
      b1.onclick = () => act('replaceWithBot', { seat: i, level: Number(lvl.value) });
      const b2 = document.createElement('button'); b2.textContent = 'Без него';
      b2.onclick = async () => (await ask(`Продолжить без игрока ${p.name}? Его карты уйдут под колоду.`, { ok: 'Продолжить без него' })) && act('continueWithout', { seat: i });
      a.append(lvl, b1, b2);
      el.appendChild(a);
    }
    return el;
  }

  function renderSeats() {
    const g = ui.g, n = g.players.length;
    const base = ui.seat >= 0 ? ui.seat : 0;
    const opps = [];
    for (let k = 1; k < n; k++) opps.push((base + k) % n);
    if (ui.seat < 0) opps.unshift(base);
    const plan = seatPlan(opps.length);
    const left = opps.slice(0, plan.left).reverse();
    const top = opps.slice(plan.left, plan.left + plan.top);
    const right = opps.slice(plan.left + plan.top);
    const boxes = { seatsLeft: left, seatsTop: top, seatsRight: right };
    if (phone()) { boxes.seatsTop = [...opps]; boxes.seatsLeft = []; boxes.seatsRight = []; }
    for (const [id, list] of Object.entries(boxes)) {
      const box = $(id);
      box.replaceChildren(...list.map(seatEl));
      box.dataset.count = list.length;
    }
    const arena = $('arena');
    arena.classList.toggle('sides', !phone() && plan.left > 0);
    arena.dataset.top = boxes.seatsTop.length;
    $('mySeat').classList.toggle('lit', myTurn());
  }

  /** Луч: мягкое пятно света переезжает к месту того, чей ход. */
  function moveSpot() {
    const spot = $('spot');
    const s = st();
    const target = !s || s.roundOver ? null : s.turn === ui.seat ? $('mySeat') : document.querySelector(`.seat[data-seat="${s.turn}"]`);
    if (!target) { spot.classList.remove('on'); return; }
    const host = $('scrGame').getBoundingClientRect();
    const r = target.getBoundingClientRect();
    spot.style.setProperty('--x', `${r.left - host.left + r.width / 2}px`);
    spot.style.setProperty('--y', `${r.top - host.top + Math.min(r.height / 2, 140)}px`);
    spot.style.setProperty('--w', `${Math.max(r.width * 1.3, 360)}px`);
    spot.style.setProperty('--h', `${Math.max(r.height * 1.2, 260)}px`);
    spot.classList.add('on');
  }

  /** Сколько места реально есть под мост: ширина обёртки без отступов и без панелей игроков, которые на неё налезают. */
  function bridgeRoom(wrap) {
    const cs = getComputedStyle(wrap);
    const r = wrap.getBoundingClientRect();
    let left = r.left + parseFloat(cs.paddingLeft), right = r.right - parseFloat(cs.paddingRight);
    const mid = (r.left + r.right) / 2;
    for (const el of document.querySelectorAll('#scrGame .seat, #scrGame .me-head, #scrGame .deck-wrap, #closedPile')) {
      const q = el.getBoundingClientRect();
      if (!q.width || q.bottom <= r.top + 4 || q.top >= r.bottom - 4 || q.right <= left || q.left >= right) continue;
      if (q.left <= left + 2 && q.right >= right - 2) continue; // целиком сверху/снизу — не мешает по ширине
      if ((q.left + q.right) / 2 < mid) left = Math.max(left, q.right + 6); else right = Math.min(right, q.left - 6);
    }
    // Не дальше краёв экрана.
    left = Math.max(left, 0); right = Math.min(right, document.documentElement.clientWidth);
    return { left, right, width: Math.max(0, right - left) };
  }

  function renderCenter() {
    const s = st();
    const deck = $('deck');
    deck.style.backgroundImage = backEl().style.backgroundImage;
    deck.classList.toggle('can', myTurn() && s.phase === 'draw');
    const ticket = s.deckTopGold && goldTicketUrl();
    if (ticket) deck.style.backgroundImage = `url(${ticket})`;
    deck.classList.toggle('gold-back', !!s.deckTopGold);
    deck.classList.toggle('gold-ticket', !!ticket);
    deck.title = s.deckTopGold ? 'Сверху золотая карта — возьмите её из колоды!' : 'Колода';
    deck.disabled = !(myTurn() && s.phase === 'draw');
    $('deckCount').textContent = `${s.deck}`;
    $('deckCount').title = 'Карт в колоде';

    // Мост: начинается у колоды и идёт влево; не помещается — переходит на следующий ряд змейкой.
    const box = $('bridge');
    box.replaceChildren();
    const cw = parseFloat(getComputedStyle(box).getPropertyValue('--bw')) || 60;
    const step = cw * 0.62;
    const room = bridgeRoom(box.parentElement);
    const width = room.width - Math.ceil(cw * 0.15); // запас, чтобы последняя карта ряда не уходила под панели
    let cols = Math.max(2, Math.floor((width - cw) / step) + 1);
    box.style.setProperty('--cols', cols);
    const canTake = myTurn() && s.canBridge && (s.phase === 'draw' || s.bridgeAgain);
    box.classList.toggle('can', canTake);
    s.bridge.forEach((c, i) => {
      const el = cardEl(c);
      if (isGold(c)) el.classList.add('gold');
      const row = Math.floor(i / cols);
      const k = i % cols;
      const leftward = row % 2 === 0;
      el.dataset.bi = i;
      el.title = label(c);
      if (i === s.bridge.length - 1) el.classList.add('last');
      if (canTake) el.onclick = async () => {
        const n = s.bridge.length - i;
        const text = n === 1 ? `Забрать ${label(c)} из моста?` : `Забрать ${label(c)} и все карты после неё (${n} шт.)?`;
        if (await ask(text, { ok: 'Забрать' })) takeBridge(i);
      };
      box.appendChild(el);
    });
    const place = n => {
      box.style.setProperty('--cols', n);
      for (const el of box.children) {
        const i = +el.dataset.bi, row = Math.floor(i / n), k = i % n, leftward = row % 2 === 0;
        el.style.gridRow = row + 1;
        el.style.gridColumn = leftward ? n - k : k + 1;
        // Индекс карты в левом верхнем углу должен оставаться виден: в рядах «влево» сверху лежит более ранняя карта.
        el.style.zIndex = row * 100 + (leftward ? 99 - k : k);
      }
    };
    place(cols);
    // Проверка по факту: левый край любой карты моста должен быть виден (не за краем экрана и не под панелью слева).
    // Если заходит — переносим на новый ряд раньше.
    const leftBound = room.left;
    for (let guard = 0; guard < 12 && cols > 2 && box.children.length > 1; guard++) {
      const minLeft = Math.min(...[...box.children].map(el => el.getBoundingClientRect().left));
      if (minLeft >= leftBound - 1) break;
      cols = Math.max(2, cols - Math.max(1, Math.ceil((leftBound - minLeft) / step)));
      place(cols);
    }

    // Закрытые сеты: общая стопка рубашкой вверх рядом с колодой. Новый закрытый сет «штампуется» сверху.
    const closed = s.melds.filter(m => m.closed);
    const pile = $('closedPile');
    pile.classList.toggle('hidden', !closed.length);
    pile.replaceChildren();
    if (closed.length) {
      const stack = document.createElement('div');
      stack.className = 'stack';
      for (let i = 0; i < Math.min(closed.length, 5); i++) stack.appendChild(backEl());
      if (ui.lastClosed != null && closed.length > ui.lastClosed) stack.lastChild.classList.add('stamp');
      const cap = document.createElement('span');
      cap.className = 'pile-count';
      cap.textContent = `закрыто: ${closed.length}`;
      pile.title = closed.map(m => `${m.slots.map(x => label(x.card)).join(' ')} — ${m.value} очк.`).join('\n');
      pile.append(stack, cap);
    }
    ui.lastClosed = closed.length;
  }

  /** Подсказка для джокера в выкладке: какую карту положить, чтобы его забрать. */
  function jokerHint(meld, slot) {
    const SIGN = { S: '♠', H: '♥', D: '♦', C: '♣' };
    const rank = rankLabel(slot.as);
    let need;
    if (meld.type === 'seq') {
      const suit = meld.slots.find(x => !x.card.joker).card.suit;
      need = [rank + SIGN[suit]];
    } else {
      const used = new Set(meld.slots.filter(x => !x.card.joker).map(x => x.card.suit));
      need = ['S', 'H', 'D', 'C'].filter(x => !used.has(x)).map(x => rank + SIGN[x]);
      if (meld.slots.length < 4) {
        return `Джокер = ${rank}. Сначала ${need.join(' или ')} добавляется в сет; забрать джокера можно, когда в сете 4 карты.`;
      }
    }
    const mine = myHand().some(c => canSwapJoker(meld, slot.card.id, c).ok);
    return `Джокер = ${rank}. Чтобы забрать его, положите ${need.join(' или ')}` +
      (mine ? ' — такая карта у вас есть: перетащите её на джокера.' : '.');
  }

  /** Выкладки одного игрока — в его секторе (мои — над рукой). */
  function fillMelds(box, owner) {
    box.replaceChildren();
    for (const m of st().melds) {
      if (m.closed || m.owner !== owner) continue;
      const el = document.createElement('div');
      el.className = 'meld';
      el.dataset.drop = `meld:${m.id}`;
      for (const s of m.slots) {
        const c = cardEl(s.card, { as: s.card.joker ? s.as : null });
        if (isGold(s.card)) c.classList.add('gold');
        if (s.card.joker) {
          c.classList.add('joker-slot');
          c.dataset.drop = `joker:${m.id}:${s.card.id}`;
          const hint = jokerHint(m, s);
          c.title = hint;
          c.addEventListener('click', () => toast(hint)); // на телефоне подсказка по нажатию
        } else c.title = label(s.card);
        // Чужого джокера тоже можно взять по клику, но перетаскиваются только карты руки.
        el.appendChild(c);
      }
      const pts = document.createElement('span');
      pts.className = 'pts';
      pts.textContent = m.value;
      el.appendChild(pts);
      box.appendChild(el);
    }
    box.classList.toggle('empty', !box.children.length);
  }

  function renderStaging() {
    const box = $('staging');
    box.replaceChildren();
    if (!ui.staging.length) return;
    let total = 0;
    let allOk = ui.staging.length > 0;
    ui.staging.forEach((group, gi) => {
      const cards = group.ids.map(cardById).filter(Boolean);
      const opts = arrangements(cards);
      const choice = opts.length ? opts[group.variant % opts.length] : null;
      if (choice) total += choice.value; else allOk = false;
      const el = document.createElement('div');
      el.className = 'stage-group' + (choice ? '' : ' bad');
      el.dataset.drop = `stage:${gi}`;
      const row = document.createElement('div');
      row.className = 'cards';
      for (const s of (choice ? choice.slots : cards.map(card => ({ card })))) {
        const c = cardEl(s.card, { as: s.card.joker ? s.as : null });
        if (isGold(s.card)) c.classList.add('gold');
        c.addEventListener('pointerdown', e => startPress(e, [s.card.id], 'stage'));
        row.appendChild(c);
      }
      const info = document.createElement('div');
      info.className = 'row small';
      info.innerHTML = choice ? `<span>${choice.type === 'set' ? 'Сет' : 'Посл.'} · ${choice.value}</span>` : '<span class="muted">не комбинация</span>';
      if (opts.length > 1) {
        const b = document.createElement('button');
        b.textContent = '⇄';
        b.title = 'Другой вариант (тип или место джокера)';
        b.onclick = () => { group.variant++; render(); };
        info.appendChild(b);
      }
      el.append(row, info);
      box.appendChild(el);
    });

    if (ui.staging.length) {
      const actions = document.createElement('div');
      actions.className = 'stage-actions';
      const opened = me().opened;
      const enough = opened || total >= openMin();
      const go = document.createElement('button');
      go.className = 'primary';
      go.textContent = `Выложить сейчас (${total})`;
      go.disabled = !allOk || !enough || !(myTurn() && st().phase === 'play');
      go.title = enough ? 'Выложить сразу — например, чтобы потом подложить к чужим выкладкам' : `Для открытия нужно ${openMin()}+ очков`;
      go.className = 'ghost';
      go.onclick = submitStaging;
      const cancel = document.createElement('button');
      cancel.textContent = 'Вернуть в руку';
      cancel.onclick = () => { ui.staging = []; render(); };
      actions.append(go, cancel);
      if (!opened) {
        const hint = document.createElement('span');
        hint.className = 'muted small';
        hint.textContent = `открытие: ${total}/${openMin()}`;
        actions.appendChild(hint);
      }
      const auto = document.createElement('span');
      auto.className = 'muted small';
      auto.textContent = readyToMeld()
        ? 'видно только вам · выложится само, когда вы сбросите карту'
        : `видно только вам · останется скрытым, пока не будет ${me().opened ? 'допустимой комбинации' : `${openMin()}+ очков`}; собирать можно и в чужой ход`;
      actions.appendChild(auto);
      box.appendChild(actions);
    }
  }

  /** Раздача: карты прилетают к игроку из колоды одна за другой. */
  function animateDeal(box) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const from = $('deck')?.getBoundingClientRect();
    if (!from) return;
    [...box.children].forEach((el, i) => {
      const r = el.getBoundingClientRect();
      el.animate([
        { transform: `translate(${from.left - r.left}px, ${from.top - r.top}px) rotate(-12deg) scale(.7)`, opacity: 0 },
        { transform: 'translate(0, 0) rotate(0) scale(1)', opacity: 1 },
      ], { duration: 420, delay: i * 55, easing: 'cubic-bezier(.2, .8, .25, 1)', fill: 'backwards' });
    });
  }

  /** Рука помещается в ширину экрана целиком: нахлёст карт считается из ширины, без прокрутки вбок. */
  function fitHand() {
    const box = $('hand');
    const first = box.querySelector('.card');
    const n = box.children.length;
    if (!first || n < 2) return box.style.setProperty('--overlap', 0);
    const cw = first.getBoundingClientRect().width;
    const avail = box.clientWidth - 8;
    // Сколько видно от каждой карты (кроме последней): не больше 65 % ширины, не меньше 22 %.
    const show = Math.min(0.65, Math.max(0.22, (avail - cw) / (n - 1) / cw));
    box.style.setProperty('--overlap', (show - 1).toFixed(3));
  }
  addEventListener('resize', () => requestAnimationFrame(fitHand));

  function renderHand() {
    const box = $('hand');
    box.replaceChildren();
    const staged = stagedIds();
    const cards = sortHand(myHand().filter(c => !staged.has(c.id)), ui.sort);
    const n = cards.length;
    box.style.setProperty('--overlap', -0.35);
    for (const c of cards) {
      const el = cardEl(c);
      if (ui.selected.has(c.id)) el.classList.add('sel');
      if (isGold(c)) { el.classList.add('gold'); el.title = 'Золотая карта'; }
      if (ui.newIds.has(c.id)) { el.classList.add('new'); el.title = 'Только что взята'; el.insertAdjacentHTML('beforeend', '<i class="new-dot" aria-hidden="true"></i>'); }
      el.addEventListener('pointerdown', e => startPress(e, dragIds(c.id), 'hand'));
      box.appendChild(el);
    }
    fitHand();
    if (ui.dealAnim) { ui.dealAnim = false; animateDeal(box); }
    const sel = [...ui.selected];
    const canPlay = myTurn() && st().phase === 'play';
    $('btnNewGroup').disabled = sel.length === 0;
    $('sortToggle').textContent = ui.sort === 'suit' ? 'По масти' : 'По достоинству';
    $('btnUndo').classList.toggle('hidden', !(myTurn() && st().canUndo));
    // Кнопка остаётся, даже если окно итогов закрыли или ушли в лобби и вернулись.
    $('btnNextRound').classList.toggle('hidden', !(st().roundOver && !ui.g.finished && ui.seat >= 0 && !ui.room.oneRound && !ui.room.cut));
    // Подснять колоду: колесо — только тому, кто подснимает.
    const cut = ui.room.cut;
    if (cut && cut.seat === ui.seat) {
      showCutWheel({ key: `${ui.room.id}:${cut.until}`, max: (cut.size || 108) - 1, seconds: Math.max(1, Math.round((cut.until - Date.now()) / 1000)), onCut: n => act('cutDeck', { n }) });
    } else closeCutWheel();
    // Всем — кто подснял колоду в этом раунде.
    const lc = ui.room.lastCut;
    const cutKey = lc && `${ui.room.id}:${ui.g.round}`;
    if (lc && !st().roundOver && ui.lastCutShown !== cutKey) {
      ui.lastCutShown = cutKey;
      toast(`Колоду подснял(а) ${ui.g.players[lc.seat]?.name || 'игрок'} — на ${lc.n}`);
    }
    $('btnDiscard').disabled = !(canPlay && sel.length === 1);
    $('myInfo').innerHTML = `${playerHtml(me().name, ui.room.flair?.[me().id], 'm')}<b class="seat-score">${me().total}</b>
      <span class="tag${me().opened ? ' on' : ''}">${me().opened ? 'открыт' : `не открыт · нужно ${openMin()}`}</span>`;
  }

  function renderStatus() {
    const s = st();
    const el = $('status');
    const g = ui.g;
    let text;
    if (g.finished) text = 'Партия окончена';
    else if (s.roundOver && ui.room.cut) text = ui.room.cut.seat === ui.seat ? 'Подснимите колоду — крутите колесо' : `${g.players[ui.room.cut.seat]?.name || 'Игрок'} подснимает колоду…`;
    else if (s.roundOver) text = 'Раунд окончен';
    else if (myTurn()) text = s.phase === 'draw'
      ? (s.canBridge ? 'Ваш ход: возьмите карту из колоды или из моста' : 'Ваш ход: возьмите карту из колоды')
      : s.bridgeAgain ? 'Выкладывайте, можно добрать из моста; сбросьте одну карту' : 'Выкладывайте комбинации и сбросьте одну карту в мост';
    else text = `Ходит ${g.players[s.turn].name}`;
    el.textContent = text;
    el.classList.toggle('mine', myTurn());
  }

  function renderResult() {
    const s = st();
    const g = ui.g;
    const key = `${g.round}:${g.finished}`;
    if (!s.roundOver || ui.lastResultShown === key) return;
    ui.lastResultShown = key;
    const r = s.roundResult;
    const rows = r ? r.scores.map(x => {
      const p = g.players[x.seat];
      return `<tr><td>${esc(p.name)}${x.seat === r.winner ? ' 🏆' : ''}</td><td>${x.table}</td><td>${x.hand ? '−' + x.hand : 0}</td><td>${x.bonus ? '+' + x.bonus : ''}</td><td><b>${x.score}</b></td><td>${p.total}</td></tr>`;
    }).join('') : '';
    const head = g.finished
      ? `<h2>Партия окончена! Победа: ${g.winners.map(i => esc(g.players[i].name)).join(', ')}</h2>`
      : `<h2>Раунд ${g.round} окончен${r?.winner != null ? ` — закрыл ${esc(g.players[r.winner].name)}` : ''}</h2>`;
    const html = `${head}${r?.kantrame ? '<p><b>КАНТРАМЕ!</b> Очки победителя удвоены.</p>' : ''}
      <table class="grid"><tr><th>Игрок</th><th>Стол</th><th>Рука</th><th>Бонус</th><th>Раунд</th><th>Всего</th></tr>${rows}</table>
      <div class="row" style="margin-top:1rem;justify-content:flex-end">
        ${g.finished ? '<button class="ghost" data-act="photo" data-keep="1">📸 Фото партии</button>' : ''}
        ${ui.seat < 0 ? '' : g.finished ? `${ui.room.manager ? '<button class="primary" data-act="again">Новая партия</button>' : ''}<button data-act="lobby">В лобби</button>` : '<button class="primary" data-act="next">Следующий раунд</button>'}
        <button data-act="close">${g.finished ? 'Остаться у стола' : 'Закрыть'}</button></div>`;
    play(g.finished ? 'win' : 'meld');
    // Праздник: моя победа в партии или кантраме — большой, моё закрытие раунда или чужое кантраме — малый.
    const iWon = g.finished && g.winners.includes(ui.seat);
    if (iWon || (r?.kantrame && r.winner === ui.seat)) celebrate(2);
    else if (r?.winner === ui.seat || r?.kantrame) celebrate(1);
    openModal(html, {
      next: () => act('nextRound'),
      lobby: () => act('leaveRoom'),
      again: () => act('startGame'),
      photo: () => showPhoto(g),
    });
  }

  /** Фото-момент: картинка с итогом партии для семейного чата. */
  function photoCanvas(g) {
    const W = 1080, H = 1350, c = document.createElement('canvas');
    c.width = W; c.height = H;
    const x = c.getContext('2d');
    const bg = x.createRadialGradient(W / 2, H * 0.35, 80, W / 2, H / 2, H * 0.8);
    bg.addColorStop(0, '#1f6b43'); bg.addColorStop(1, '#0a2a1a');
    x.fillStyle = bg; x.fillRect(0, 0, W, H);
    x.strokeStyle = '#d8b45a'; x.lineWidth = 6; x.strokeRect(36, 36, W - 72, H - 72);
    x.lineWidth = 2; x.strokeRect(52, 52, W - 104, H - 104);
    const font = (w, s) => `${w} ${s}px "Golos Text", system-ui, sans-serif`;
    x.textAlign = 'center';
    x.fillStyle = '#d8b45a'; x.font = font(800, 64); x.fillText('Тысяча Благого', W / 2, 150);
    x.fillStyle = '#efe5cc'; x.font = font(500, 36); x.fillText(ui.room.name, W / 2, 210);
    x.fillStyle = '#b8b09a'; x.font = font(400, 30);
    x.fillText(`${new Date().toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })} · раундов: ${g.round}`, W / 2, 256);
    const win = g.winners.map(i => g.players[i].name).join(', ');
    x.font = font(400, 120); x.fillText('🏆', W / 2, 420);
    x.fillStyle = '#ffe08a'; x.font = font(800, 64); x.fillText(win, W / 2, 520);
    x.fillStyle = '#efe5cc'; x.font = font(500, 34); x.fillText(g.winners.length > 1 ? 'делят победу' : 'побеждает в партии', W / 2, 570);
    const order = g.players.map((p, i) => ({ p, i })).sort((a, b) => b.p.total - a.p.total);
    order.forEach(({ p, i }, k) => {
      const y = 680 + k * 86;
      x.fillStyle = k % 2 ? 'rgba(255,255,255,.04)' : 'rgba(216,180,90,.10)';
      x.fillRect(150, y - 56, W - 300, 76);
      x.textAlign = 'left'; x.fillStyle = g.winners.includes(i) ? '#ffe08a' : '#efe5cc'; x.font = font(700, 40);
      x.fillText(`${k + 1}. ${p.name}${p.bot ? ' (бот)' : ''}`, 180, y);
      x.textAlign = 'right'; x.font = font(800, 44); x.fillText(String(p.total), W - 180, y);
    });
    x.textAlign = 'center'; x.fillStyle = '#b8b09a'; x.font = font(400, 28); x.fillText('play1000.ru', W / 2, H - 90);
    return c;
  }
  function showPhoto(g) {
    const c = photoCanvas(g);
    const url = c.toDataURL('image/png');
    openModal(`<h2>Фото партии</h2><img src="${url}" alt="Итог партии" class="photo-moment">
      <p class="small muted">На телефоне — долгое нажатие на картинку, чтобы сохранить.</p>
      <div class="row" style="justify-content:flex-end"><button class="primary" data-act="share" data-keep="1">Поделиться</button><a class="btn ghost" download="tysyacha-${Date.now()}.png" href="${url}">Скачать</a><button data-act="close">Закрыть</button></div>`, {
      share: () => c.toBlob(async blob => {
        const file = new File([blob], 'tysyacha.png', { type: 'image/png' });
        if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file], text: 'Наша партия в «Тысячу Благого»' }); } catch { /* отменили */ } }
        else toast('Здесь «поделиться» недоступно — сохраните картинку и отправьте её в чат');
      }),
    });
  }

  // Черновики живут в браузере (их видите только вы) и переживают перезагрузку страницы в пределах раунда.
  const stageKey = () => `staging:${ui.room?.id}:${ui.g?.round}`;
  function loadStaging() {
    try { const v = JSON.parse(localStorage.getItem(stageKey()) || '[]'); return Array.isArray(v) ? v.filter(g => Array.isArray(g?.ids)) : []; } catch { return []; }
  }

  function render() {
    if (!ui.g || !st()) return;
    // Убираем выбранные/отложенные карты, которых больше нет в руке.
    const ids = new Set(myHand().map(c => c.id));
    for (const id of [...ui.selected]) if (!ids.has(id)) ui.selected.delete(id);
    ui.staging.forEach(g => { g.ids = g.ids.filter(id => ids.has(id)); });
    ui.staging = ui.staging.filter(g => g.ids.length);
    try { localStorage.setItem(stageKey(), JSON.stringify(ui.staging)); } catch {}

    $('gameTitle').textContent = ui.room.name;
    $('btnLeaveGame').classList.toggle('hidden', !ui.g.finished);
    const teams = ui.g.teams ? ` · команды: ${ui.g.teams.map((t, k) => `${k + 1}) ${t.seats.map(i => ui.g.players[i].name).join(' + ')} — ${t.total}`).join(', ')} из ${ui.g.teamTarget}` : '';
    const mar = ui.room.marathon ? ` · марафон: партия ${Math.min(ui.room.marathon.done + 1, ui.room.marathon.games)} из ${ui.room.marathon.games}` : '';
    $('roundInfo').textContent = `Раунд ${ui.g.round} · до ${ui.g.target || 1000} · сдаёт ${ui.g.players[ui.g.dealer].name}${teams}${mar}`;
    const m = st().mod;
    const house = ui.g.house || [];
    $('chaosBanner').classList.toggle('hidden', !m && !house.length);
    $('chaosBanner').innerHTML = [m ? `<b>Хаос: ${esc(m.name)}</b> — ${esc(m.desc)}` : '',
      house.length ? `<b>Домашние правила:</b> ${house.map(h => esc(h.desc)).join('; ')}` : ''].filter(Boolean).join('<br>');
    renderSeats();
    renderCenter();
    if (ui.seat >= 0) {
      fillMelds($('myMelds'), ui.seat);
      renderStaging();
      renderHand();
      renderStatus();
    }
    requestAnimationFrame(moveSpot);
    renderResult();
  }

  // Нажатие вместо перетаскивания: выбрали карты в руке — нажмите на выкладку (свою или соперника), черновик или мост.
  document.addEventListener('click', e => {
    if (!ui.g || !ui.selected.size || !st() || st().roundOver) return;
    const zone = e.target.closest('#scrGame [data-drop]');
    if (!zone || zone.closest('#hand') || zone.dataset.drop === 'hand') return;
    const draftZone = /^stage/.test(zone.dataset.drop);
    if (!draftZone && (!myTurn() || st().phase !== 'play')) return;
    e.preventDefault(); e.stopPropagation();
    const r = zone.getBoundingClientRect();
    onDrop({ ids: [...ui.selected], source: 'hand' }, { el: zone, kind: zone.dataset.drop, side: e.clientX < r.left + r.width / 2 ? 'low' : 'high' });
  }, true);

  // ---------- кнопки ----------
  $('btnNextRound').onclick = () => act('nextRound');
  $('deck').onclick = () => myTurn() && st().phase === 'draw' && draw();
  $('sortToggle').onclick = () => { ui.sort = ui.sort === 'suit' ? 'rank' : 'suit'; localStorage.setItem('sort', ui.sort); render(); };
  $('btnNewGroup').onclick = () => ui.selected.size && stage([...ui.selected], null);
  $('btnHint').onclick = async () => {
    if ($('btnHint').dataset.paid) {
      const r = await api('/api/hint', {});
      if (!r.ok) return toast(r.error);
      toast(`Подсказка: −${r.paid} фишек (осталось ${r.chips})`);
    }
    const staged = stagedIds();
    const free = myHand().filter(c => !staged.has(c.id));
    const best = bestMelds(free);
    if (!best.melds.length) return toast('Готовых комбинаций в руке нет');
    for (const m of best.melds) ui.staging.push({ ids: m.cards.map(c => c.id), variant: 0 });
    ui.selected.clear();
    render();
    if (!me().opened && best.value < openMin()) toast(`На открытие пока не хватает: ${best.value} из ${openMin()}`);
  };
  $('btnDiscard').onclick = () => ui.selected.size === 1 && discard([...ui.selected][0]);
  const undo = async () => {
    const r = await act('undo');
    if (r.ok) { ui.staging = []; ui.selected.clear(); play('card'); }
  };
  $('btnUndo').onclick = undo;
  $('btnLeaveGame').onclick = () => act('leaveRoom');
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.target.closest?.('input, textarea')) {
      if (myTurn() && st()?.canUndo && !document.querySelector('.modal:not(.hidden)')) { e.preventDefault(); undo(); }
    }
  });
  // Enter — сбросить выделенную карту (если сейчас ваш ход и карта уже взята).
  document.addEventListener('keydown', e => {
    if (e.key !== 'Enter' || e.repeat || e.isComposing) return;
    if (e.target.closest?.('input, textarea, select, button')) return;
    if (document.querySelector('.modal:not(.hidden)') || $('scrGame').classList.contains('hidden')) return;
    if (!myTurn() || st().phase !== 'play') return;
    if (ui.selected.size !== 1) { toast('Выделите одну карту для сброса'); return; }
    e.preventDefault();
    discard([...ui.selected][0]);
  });
  let resizeFrame = 0;
  let lastWrapW = 0;
  if (window.ResizeObserver) new ResizeObserver(([e]) => {
    const w = Math.round(e.contentRect.width);
    if (Math.abs(w - lastWrapW) < 4) return;
    lastWrapW = w;
    cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(render);
  }).observe($('bridge').parentElement);
  window.addEventListener('resize', () => {
    cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(render);
  });

  return {
    update(room) {
      const prevTurn = ui.lastTurn;
      const prevRound = ui.lastRound;
      ui.room = room;
      ui.g = room.game;
      // Новые реплики ботов — облачком над их местом на 5 секунд.
      for (const m of room.chat || []) {
        if (m.bot && m.at > ui.chatSeenAt) {
          ui.bubbles.set(m.name, { text: m.text, until: Date.now() + 5000 });
          setTimeout(render, 5100);
        }
      }
      ui.chatSeenAt = Math.max(ui.chatSeenAt, ...(room.chat || []).map(m => m.at || 0));
      ui.seat = ui.g.you ?? -1;
      const s = st();
      if (s) {
        const turnKey = `${ui.g.round}:${s.turn}:${s.roundOver}`;
        const ids = new Set(myHand().map(c => c.id));
        if (prevRound !== ui.g.round) { ui.staging = loadStaging(); ui.selected.clear(); ui.newIds = new Set(); play('deal'); ui.dealAnim = true; }
        else {
          if (prevTurn !== turnKey && myTurn()) play('turn');
          const added = [...ids].filter(id => !ui.lastHandIds?.has(id));
          if (added.length) ui.newIds = new Set(added);
          else if (!myTurn()) ui.newIds = new Set();
        }
        ui.lastHandIds = ids;
        ui.lastTurn = turnKey;
        ui.lastRound = ui.g.round;
      }
      render();
    },
    rerender: render,
    scoresHtml() {
      const g = ui.g;
      if (!g) return '<p>Игра не начата</p>';
      const head = g.players.map(p => `<th>${esc(p.name)}</th>`).join('');
      const rows = g.rounds.map((r, i) => `<tr><td>${i + 1}</td>${r.map(v => `<td>${v}</td>`).join('')}</tr>`).join('');
      const tot = g.players.map(p => `<td><b>${p.total}</b></td>`).join('');
      return `<h2>Очки</h2><table class="grid"><tr><th>Раунд</th>${head}</tr>${rows}<tr><td>Итого</td>${tot}</tr></table>
        <h3 style="margin-top:1rem">Журнал</h3><div class="small muted">${(st()?.log || []).slice().reverse().map(esc).join('<br>')}</div>`;
    },
  };
}

export const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
