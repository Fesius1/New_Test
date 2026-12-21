// Игровой стол: отрисовка состояния с сервера и действия игрока.
import { arrangements, planExtension, canSwapJoker, OPEN_MIN } from '/shared/rules.js';
import { bestMelds } from '/shared/analysis.js';
import { cardEl, backEl, sortHand, label, rankLabel } from './cards.js';
import { play } from './sound.js';
import { ask } from './dialog.js';
import { playerHtml } from './flair.js';

const $ = id => document.getElementById(id);

export function createTable({ emit, toast, openModal, levels }) {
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
    newIds: new Set(),     // только что взятые карты — подсвечиваются
  };

  const st = () => ui.g?.state;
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

  const draw = () => act('draw').then(r => r.ok && play('card'));
  const takeBridge = index => act('takeBridge', { index }).then(r => r.ok && play('deal'));

  async function discard(id) {
    const r = await act('discard', { cardId: id });
    if (r.ok) { ui.selected.delete(id); play('card'); }
  }

  async function submitStaging() {
    const groups = ui.staging.map(stagedChoice);
    if (groups.some(g => !g)) return toast('Есть недопустимая комбинация');
    const r = await act('meld', { groups: groups.map(g => ({ type: g.type, cards: g.cards.map(c => c.id) })) });
    if (r.ok) { ui.staging = []; ui.selected.clear(); play('meld'); render(); }
  }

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
    drag = { ids, source, x: e.clientX, y: e.clientY, active: false, ghost: null, target: null, el: e.currentTarget };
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
    if (t) onDrop(d, t);
    else render();
  }

  function onTap(d) {
    const [id] = d.ids;
    if (d.source === 'stage') { removeFromStaging([id]); render(); return; }
    if (ui.selected.has(id)) ui.selected.delete(id); else ui.selected.add(id);
    render();
  }

  function onDrop(d, t) {
    const [kind, arg, arg2] = t.kind.split(':');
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
  function renderOpponents() {
    const box = $('opponents');
    box.replaceChildren();
    const g = ui.g;
    const offlineIds = new Set(ui.room.members.filter(m => !m.online).map(m => m.id));
    g.players.forEach((p, i) => {
      const el = document.createElement('div');
      el.className = 'opp' + (st() && !st().roundOver && st().turn === i ? ' turn' : '') + (p.out ? ' out' : '');
      const offline = !p.bot && offlineIds.has(p.id);
      el.innerHTML = `<div class="name"></div>
        <div class="meta"><span>🂠 ${p.cards}</span><b>${p.total}</b>
        ${p.opened ? '<span class="tag">открыт</span>' : ''}${p.bot ? `<span class="tag bot" title="Бот">${esc(levels().find(l => l.level === p.level)?.name || 'бот')}</span>` : ''}
        ${offline ? '<span class="tag off">не в сети</span>' : ''}${p.out ? '<span class="tag">выбыл</span>' : ''}
        ${i === g.dealer ? '<span class="tag" title="Сдающий">сдаёт</span>' : ''}</div>`;
      el.querySelector('.name').innerHTML = playerHtml((i === ui.seat ? 'Вы · ' : '') + p.name, p.bot ? null : ui.room.flair?.[p.id], 's');
      if (offline && !p.out && ui.room.manager && !g.finished) {
        const a = document.createElement('div');
        a.className = 'actions';
        const lvl = document.createElement('select');
        lvl.innerHTML = levels().map(l => `<option value="${l.level}" ${l.level === 3 ? 'selected' : ''}>${esc(l.name)}</option>`).join('');
        lvl.title = 'Уровень бота';
        const b1 = document.createElement('button'); b1.textContent = 'Заменить ботом';
        b1.onclick = () => act('replaceWithBot', { seat: i, level: Number(lvl.value) });
        a.appendChild(lvl);
        const b2 = document.createElement('button'); b2.textContent = 'Без него';
        b2.onclick = async () => (await ask(`Продолжить без игрока ${p.name}? Его карты уйдут под колоду.`, { ok: 'Продолжить без него' })) && act('continueWithout', { seat: i });
        a.append(b1, b2);
        el.appendChild(a);
      }
      box.appendChild(el);
    });
  }

  function renderCenter() {
    const s = st();
    const deck = $('deck');
    deck.style.backgroundImage = backEl().style.backgroundImage;
    deck.classList.toggle('can', myTurn() && s.phase === 'draw');
    deck.disabled = !(myTurn() && s.phase === 'draw');
    $('deckCount').textContent = `колода: ${s.deck}`;

    const box = $('bridge');
    box.replaceChildren();
    const cols = Math.max(4, Math.floor(box.parentElement.clientWidth / (parseFloat(getComputedStyle(box).getPropertyValue('--cw')) * 0.55 || 40)) - 1);
    box.style.setProperty('--cols', cols);
    // Из моста можно брать и повторно в тот же ход, если до этого карты брались из моста.
    const canTake = myTurn() && me().opened && (s.phase === 'draw' || s.bridgeAgain);
    box.classList.toggle('can', canTake);
    s.bridge.forEach((c, i) => {
      const el = cardEl(c);
      const row = Math.floor(i / cols);
      const col = i % cols;
      el.style.gridRow = row + 1;
      el.style.gridColumn = (row % 2 ? cols - col : col + 1); // змейка
      el.style.zIndex = i;
      el.title = label(c);
      if (canTake) el.onclick = async () => {
        const n = s.bridge.length - i;
        const text = n === 1 ? `Забрать ${label(c)} из моста?` : `Забрать ${label(c)} и все карты после неё (${n} шт.)?`;
        if (await ask(text, { ok: 'Забрать' })) takeBridge(i);
      };
      box.appendChild(el);
    });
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

  function renderMelds() {
    const box = $('melds');
    box.replaceChildren();
    // Закрытые сеты (4 настоящие карты) лежат рубашкой вверх в общей стопке.
    const closed = st().melds.filter(m => m.closed);
    if (closed.length) {
      const pile = document.createElement('div');
      pile.className = 'closed-pile';
      const stack = document.createElement('div');
      stack.className = 'stack';
      for (let i = 0; i < Math.min(closed.length, 6); i++) stack.appendChild(backEl());
      const cap = document.createElement('span');
      cap.className = 'muted small';
      cap.textContent = `Закрытые сеты: ${closed.length}`;
      pile.title = closed.map(m => `${m.slots.map(s => label(s.card)).join(' ')} — ${m.value} очк.`).join('\n');
      pile.append(stack, cap);
      box.appendChild(pile);
    }
    const byOwner = new Map();
    for (const m of st().melds) if (!m.closed) byOwner.set(m.owner, [...(byOwner.get(m.owner) || []), m]);
    for (const [owner, melds] of byOwner) {
      const row = document.createElement('div');
      row.className = 'meld-row';
      const title = document.createElement('div');
      title.className = 'meld-owner';
      title.textContent = owner === ui.seat ? 'Ваши выкладки' : ui.g.players[owner].name;
      row.appendChild(title);
      for (const m of melds) {
        const el = document.createElement('div');
        el.className = 'meld';
        el.dataset.drop = `meld:${m.id}`;
        for (const s of m.slots) {
          const c = cardEl(s.card, { as: s.card.joker ? s.as : null });
          if (s.card.joker) { c.classList.add('joker-slot'); c.dataset.drop = `joker:${m.id}:${s.card.id}`; }
          if (s.card.joker) {
            const hint = jokerHint(m, s);
            c.title = hint;
            c.addEventListener('click', () => toast(hint)); // на телефоне подсказка по нажатию
          } else c.title = label(s.card);
          el.appendChild(c);
        }
        const pts = document.createElement('span');
        pts.className = 'pts';
        pts.textContent = m.value;
        el.appendChild(pts);
        row.appendChild(el);
      }
      box.appendChild(row);
    }
  }

  function renderStaging() {
    const box = $('staging');
    box.replaceChildren();
    if (!ui.staging.length && !(myTurn() && st().phase === 'play')) return;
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
    const add = document.createElement('div');
    add.className = 'stage-new';
    add.dataset.drop = 'stage-new';
    add.title = 'Перетащите сюда карты для новой комбинации';
    add.textContent = '+';
    box.appendChild(add);
    if (ui.staging.length) {
      const actions = document.createElement('div');
      actions.className = 'stage-actions';
      const opened = me().opened;
      const enough = opened || total >= OPEN_MIN;
      const go = document.createElement('button');
      go.className = 'primary';
      go.textContent = `Выложить (${total})`;
      go.disabled = !allOk || !enough || !(myTurn() && st().phase === 'play');
      go.title = enough ? '' : `Для открытия нужно ${OPEN_MIN}+ очков`;
      go.onclick = submitStaging;
      const cancel = document.createElement('button');
      cancel.textContent = 'Вернуть в руку';
      cancel.onclick = () => { ui.staging = []; render(); };
      actions.append(go, cancel);
      if (!opened) {
        const hint = document.createElement('span');
        hint.className = 'muted small';
        hint.textContent = `открытие: ${total}/${OPEN_MIN}`;
        actions.appendChild(hint);
      }
      box.appendChild(actions);
    }
  }

  function renderHand() {
    const box = $('hand');
    box.replaceChildren();
    const staged = stagedIds();
    const cards = sortHand(myHand().filter(c => !staged.has(c.id)), ui.sort);
    const n = cards.length;
    box.style.setProperty('--overlap', n > 14 ? -0.6 : n > 10 ? -0.5 : -0.35);
    for (const c of cards) {
      const el = cardEl(c);
      if (ui.selected.has(c.id)) el.classList.add('sel');
      if (ui.newIds.has(c.id)) { el.classList.add('new'); el.title = 'Только что взята'; }
      el.addEventListener('pointerdown', e => startPress(e, dragIds(c.id), 'hand'));
      box.appendChild(el);
    }
    const sel = [...ui.selected];
    const canPlay = myTurn() && st().phase === 'play';
    $('btnNewGroup').disabled = sel.length === 0;
    $('btnUndo').classList.toggle('hidden', !(myTurn() && st().canUndo));
    $('btnDiscard').disabled = !(canPlay && sel.length === 1);
    $('myInfo').textContent = `${me().name}: ${me().total} очк. · ${me().opened ? 'открыт' : `не открыт (нужно ${OPEN_MIN})`}`;
  }

  function renderStatus() {
    const s = st();
    const el = $('status');
    const g = ui.g;
    let text;
    if (g.finished) text = 'Партия окончена';
    else if (s.roundOver) text = 'Раунд окончен';
    else if (myTurn()) text = s.phase === 'draw'
      ? (me().opened ? 'Ваш ход: возьмите карту из колоды или из моста' : 'Ваш ход: возьмите карту из колоды')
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
        ${g.finished ? (ui.room.manager ? '<button class="primary" data-act="again">Новая партия</button>' : '') : '<button class="primary" data-act="next">Следующий раунд</button>'}
        <button data-act="close">Закрыть</button></div>`;
    play(g.finished ? 'win' : 'meld');
    openModal(html, {
      next: () => act('nextRound'),
      again: () => act('startGame'),
    });
  }

  function render() {
    if (!ui.g || !st()) return;
    // Убираем выбранные/отложенные карты, которых больше нет в руке.
    const ids = new Set(myHand().map(c => c.id));
    for (const id of [...ui.selected]) if (!ids.has(id)) ui.selected.delete(id);
    ui.staging.forEach(g => { g.ids = g.ids.filter(id => ids.has(id)); });
    ui.staging = ui.staging.filter(g => g.ids.length);

    $('gameTitle').textContent = ui.room.name;
    $('roundInfo').textContent = `Раунд ${ui.g.round} · сдаёт ${ui.g.players[ui.g.dealer].name}`;
    renderOpponents();
    renderCenter();
    renderMelds();
    renderStaging();
    renderHand();
    renderStatus();
    renderResult();
  }

  // ---------- кнопки ----------
  $('deck').onclick = () => myTurn() && st().phase === 'draw' && draw();
  $('sortSuit').onclick = () => { ui.sort = 'suit'; localStorage.setItem('sort', 'suit'); render(); };
  $('sortRank').onclick = () => { ui.sort = 'rank'; localStorage.setItem('sort', 'rank'); render(); };
  $('btnNewGroup').onclick = () => ui.selected.size && stage([...ui.selected], null);
  $('btnHint').onclick = () => {
    const staged = stagedIds();
    const free = myHand().filter(c => !staged.has(c.id));
    const best = bestMelds(free);
    if (!best.melds.length) return toast('Готовых комбинаций в руке нет');
    for (const m of best.melds) ui.staging.push({ ids: m.cards.map(c => c.id), variant: 0 });
    ui.selected.clear();
    render();
    if (!me().opened && best.value < OPEN_MIN) toast(`На открытие пока не хватает: ${best.value} из ${OPEN_MIN}`);
  };
  $('btnDiscard').onclick = () => ui.selected.size === 1 && discard([...ui.selected][0]);
  const undo = async () => {
    const r = await act('undo');
    if (r.ok) { ui.staging = []; ui.selected.clear(); play('card'); }
  };
  $('btnUndo').onclick = undo;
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
      ui.seat = ui.g.you ?? -1;
      const s = st();
      if (s) {
        const turnKey = `${ui.g.round}:${s.turn}:${s.roundOver}`;
        const ids = new Set(myHand().map(c => c.id));
        if (prevRound !== ui.g.round) { ui.staging = []; ui.selected.clear(); ui.newIds = new Set(); play('deal'); }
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
