// Точка входа клиента: вход, лобби, ожидание, игра, окна профиля и настроек.
import { setCatalog, applySettings, cardEl, backEl } from './cards.js';
import { setSound, soundOn, play } from './sound.js';
import { createTable, esc } from './table.js';
import { pickBanner } from './banners.js';
import { ask } from './dialog.js';
import { playerHtml, avatarHtml, showcaseHtml } from './flair.js';

const $ = id => document.getElementById(id);
const screens = ['scrAuth', 'scrLobby', 'scrWait', 'scrGame'];
const show = id => screens.forEach(s => $(s).classList.toggle('hidden', s !== id));

const app = { profile: null, socket: null, room: null, lobby: [], myGames: [], chatSeen: 0, token: null };

// ---------- Telegram Mini App ----------
// Внутри Telegram: полный экран, без закрытия свайпом (мешает перетаскивать карты), автовход по подписи Telegram.
const tg = window.Telegram?.WebApp?.initData ? window.Telegram.WebApp : null;
if (tg) {
  document.documentElement.classList.add('tg');
  tg.ready();
  tg.expand();
  try { tg.requestFullscreen?.(); } catch { /* старый клиент Telegram */ }
  try { tg.disableVerticalSwipes?.(); } catch { /* старый клиент Telegram */ }
  try { tg.setHeaderColor?.('#14382a'); tg.setBackgroundColor?.('#14382a'); } catch { /* нет поддержки */ }
  tg.enableClosingConfirmation?.();
}

// ---------- служебное ----------
let toastTimer;
function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3500);
}

let noticeTimer;
function notice(html) {
  const el = $('notice');
  el.innerHTML = html;
  el.classList.remove('hidden');
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => el.classList.add('hidden'), 6000);
}

function openModal(html, handlers = {}) {
  $('modalBody').innerHTML = html;
  $('modal').classList.remove('hidden');
  $('modalBody').querySelectorAll('[data-act]').forEach(b => {
    b.onclick = async () => {
      const fn = handlers[b.dataset.act];
      if (fn) await fn(b);
      if (b.dataset.act === 'close' || !b.dataset.keep) closeModal();
    };
  });
}
const closeModal = () => $('modal').classList.add('hidden');
$('modal').addEventListener('click', e => { if (e.target === $('modal')) closeModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });

async function api(path, body) {
  const headers = app.token ? { authorization: `Bearer ${app.token}` } : {};
  const res = await fetch(path, body === undefined ? { headers } : {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  return res.json().catch(() => ({ ok: false, error: 'Сервер недоступен' }));
}

const emit = (event, payload = {}) => new Promise(resolve => {
  if (!app.socket?.connected) return resolve({ ok: false, error: 'Нет связи с сервером' });
  app.socket.timeout(10000).emit(event, payload, (err, res) => resolve(err ? { ok: false, error: 'Сервер не ответил' } : res));
});

// ---------- профиль и оформление ----------
function setProfile(p) {
  app.profile = p;
  setCatalog({ decks: p.decks, backs: p.backs, tables: p.tables });
  applySettings(p.settings);
  setSound(p.settings.sound);
  $('btnSound').textContent = soundOn() ? '🔊' : '🔇';
  $('godLink').classList.toggle('hidden', !p.user.admin);
  const sel = $('botLevel');
  const saved = Number(localStorage.getItem('botLevel')) || 3;
  showNotices(p.notices);
  sel.innerHTML = (p.botLevels || []).map(l => `<option value="${l.level}" ${l.level === saved ? 'selected' : ''}>${l.level}. ${esc(l.name)}${l.note ? ` (${esc(l.note)})` : ''}</option>`).join('');
}
const MEDAL = ['🥇', '🥈', '🥉'];
const MEDAL_CLASS = ['gold', 'silver', 'bronze'];
const creatorBadge = () => `<div class="creator"><img src="/badges/creator.webp" alt="" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'creator-mark',textContent:'✒'}))">
  <div><b>Создатель Тысячи</b><div class="small">Эта игра существует, потому что её придумали и построили вы. Единственная в своём роде награда: её нельзя заработать и нельзя отобрать.</div></div></div>`;

/** Непрочитанные уведомления (медали) — по очереди, затем отметка «прочитано». */
function showNotices(list) {
  if (!list?.length) return;
  list.forEach((n, i) => setTimeout(() => notice(esc(n.text)), i * 6500));
  api('/api/notices/seen', { upTo: list[list.length - 1].id });
}
const levelName = level => app.profile?.botLevels?.find(l => l.level === level)?.name || '';

async function saveSettings(patch) {
  const r = await api('/api/settings', patch);
  if (!r.ok) return toast(r.error);
  app.profile.settings = r.settings;
  applySettings(r.settings);
  setSound(r.settings.sound);
  $('btnSound').textContent = soundOn() ? '🔊' : '🔇';
  table.rerender();
}

const RARITY = { common: 'Common', rare: 'Rare', epic: 'Epic', legendary: 'Legendary' };

const modals = {
  async profile() {
    const r = await api('/api/me');
    if (r.ok && r.user) setProfile(r);
    const p = app.profile;
    const s = p.stats || {};
    const got = p.achievements.filter(a => a.unlocked).length;
    const showcase = p.settings.showcase || [];
    const ach = p.achievements.map(a => {
      const hidden = a.secret && !a.unlocked;
      const icon = a.badge && !hidden ? `<img class="badge" src="/badges/${a.id}.webp" alt="">` : `<span class="dot" title="${RARITY[a.rarity] || ''}"></span>`;
      return `<div class="ach r-${a.rarity || 'common'} ${a.unlocked ? '' : 'locked'}">${icon}
        <div class="grow"><b>${hidden ? '???' : esc(a.name)}</b><div class="small muted">${hidden ? 'Секретное достижение' : esc(a.desc)}</div></div>
        ${a.unlocked ? `<button class="ghost pick${showcase.includes(a.id) ? ' on' : ''}" data-pick="${a.id}" title="На витрину рядом с именем (до трёх)">${showcase.includes(a.id) ? '★' : '☆'}</button>` : ''}</div>`;
    }).join('');
    const banner = pickBanner(s);
    const rate = s.games ? Math.round((100 * s.wins) / s.games) : 0;
    const medals = (p.medals || []).map(m => `<div class="medal ${MEDAL_CLASS[m.place]}">${MEDAL[m.place]} <b>${esc(m.name)}</b> <span class="small muted">${m.value} ${esc(m.unit)}</span></div>`).join('');
    openModal(`<h2 class="player">${avatarHtml(p.user.login, p.flair, 'l')}<span class="pname">${esc(p.user.login)}<small class="subtitle">${esc(p.flair?.subtitle || '')}</small></span>${showcaseHtml(p.flair)}</h2>
      ${p.flair?.level ? `<div class="level"><b>Уровень ${p.flair.level}</b> · ${esc(p.flair.title)}
        <div class="xpbar"><span style="width:${p.flair.next ? Math.min(100, Math.round(100 * (p.flair.xp - p.flair.cur) / (p.flair.next - p.flair.cur))) : 100}%"></span></div>
        <span class="small muted">${p.flair.next ? `опыт ${p.flair.xp} из ${p.flair.next} до уровня ${p.flair.level + 1}` : `опыт ${p.flair.xp}: высшее звание`}</span></div>` : ''}
      <label class="row small" style="gap:.5rem;margin:-.4rem 0 1rem">Титул под ником
        <select id="subtitleSel"><option value="rank">Звание: ${esc(p.flair?.title || '')}</option>
        ${p.user.creator ? `<option value="creator" ${p.settings.subtitle === 'creator' ? 'selected' : ''}>Создатель Тысячи</option>` : ''}
        ${p.achievements.filter(a => a.unlocked).map(a => `<option value="${a.id}" ${p.settings.subtitle === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>
      ${p.user.creator ? creatorBadge() : ''}
      ${medals ? `<h3>Живые медали</h3><div class="medals">${medals}</div>` : ''}
      <div class="banner tone-${banner.tone}"><b>${esc(banner.title)}</b><p>${esc(banner.text)}</p>
        ${s.games ? `<span class="small muted">Побед: ${rate} % (${s.wins} из ${s.games})</span>` : ''}</div>
      <div class="stats">
        <div><b>${s.games ?? 0}</b>партий</div><div><b>${s.wins ?? 0}</b>побед</div>
        <div><b>${s.round_wins ?? 0}</b>раундов закрыто</div><div><b>${s.kantrame ?? 0}</b>кантраме</div>
        <div><b>${s.points ?? 0}</b>очков всего</div><div><b>${s.best_game ?? '—'}</b>лучшая партия</div>
      </div>
      <h3>Достижения ${got}/${p.achievements.length}</h3>
      <p class="small muted">★ — достижения на витрине рядом с вашим именем (до трёх). Если не выбрать, показываются самые редкие.</p>${ach}
      <div class="row" style="margin-top:1rem;justify-content:flex-end"><button data-act="close">Закрыть</button></div>`);
    $('subtitleSel').onchange = async e => { await saveSettings({ subtitle: e.target.value }); modals.profile(); };
    $('modalBody').querySelectorAll('[data-pick]').forEach(b => {
      b.onclick = async () => {
        const id = b.dataset.pick;
        let next = showcase.includes(id) ? showcase.filter(x => x !== id) : [...showcase, id];
        if (next.length > 3) return toast('На витрине помещается три достижения: сначала уберите одно');
        await saveSettings({ showcase: next });
        modals.profile();
      };
    });
  },

  async leaders() {
    const r = await api('/api/leaderboard');
    const rows = (r.leaderboard || []).map((x, i) => `<tr><td>${i + 1}. ${playerHtml(x.login, x.flair, 's')}</td><td>${x.wins}</td><td>${x.games}</td><td>${x.round_wins}</td><td>${x.points}</td></tr>`).join('');
    const board = (r.medals || []).map(n => `<div class="nom"><b>${esc(n.name)}</b><span class="small muted">${esc(n.unit)}</span>
      ${n.holders.length ? n.holders.map(h => `<div class="medal ${MEDAL_CLASS[h.place]}">${MEDAL[h.place]} ${esc(h.login)} <span class="small muted">${h.value}</span></div>`).join('') : '<div class="small muted">свободно</div>'}</div>`).join('');
    openModal(`<h2>Рейтинг</h2>
      <h3>Живые медали</h3><p class="small muted">Медаль принадлежит тому, кто держит рекорд сейчас. Побьёте рекорд, и она перейдёт к вам.</p>
      <div class="noms">${board}</div>
      <h3>Таблица</h3><table class="grid"><tr><th>Игрок</th><th>Победы</th><th>Партии</th><th>Раунды</th><th>Очки</th></tr>${rows || '<tr><td colspan="5">Пока никого</td></tr>'}</table>
      <div class="row" style="margin-top:1rem;justify-content:flex-end"><button data-act="close">Закрыть</button></div>`);
  },

  settings() {
    const p = app.profile;
    const sample = [{ id: 'a', suit: 'S', rank: 1 }, { id: 'b', suit: 'H', rank: 13 }, { id: 'c', suit: 'D', rank: 12 }, { id: 'd', suit: 'C', rank: 11 }, { id: 'e', joker: true, color: 'red' }];
    openModal(`<h2>Оформление</h2>
      <h3>Колода</h3><div id="deckList" class="stack"></div>
      <h3 style="margin-top:1rem">Стол</h3><div id="tableList" class="gallery tables"></div>
      <h3 style="margin-top:1rem">Рубашка</h3><div id="backList" class="gallery"></div>
      <label class="row" style="margin-top:1rem"><input type="checkbox" id="soundToggle" ${p.settings.sound ? 'checked' : ''}> Звук</label>
      <div class="row" style="margin-top:1rem;justify-content:flex-end"><button data-act="close">Готово</button></div>`);
    const deckList = $('deckList');
    for (const d of p.decks) {
      const b = document.createElement('button');
      b.className = 'row' + (d.id === p.settings.deck ? ' primary' : '');
      const prev = document.createElement('span');
      prev.className = 'deck-preview';
      sample.forEach(c => prev.appendChild(cardEl(c, { deckId: d.id })));
      const name = document.createElement('span');
      name.className = 'grow';
      name.textContent = d.name;
      b.append(name, prev);
      b.title = d.attribution || '';
      b.onclick = async () => { await saveSettings({ deck: d.id }); modals.settings(); };
      deckList.appendChild(b);
    }
    const tableList = $('tableList');
    for (const t of p.tables || []) {
      const item = document.createElement('button');
      item.className = 'item' + (t.id === p.settings.table ? ' active' : '') + (t.unlocked ? '' : ' locked');
      const thumb = document.createElement('span');
      thumb.className = 'table-thumb';
      thumb.style.backgroundImage = `url("/tables/${t.file}")`;
      const cap = document.createElement('span');
      const ach = p.achievements.find(a => a.id === t.achievement);
      cap.textContent = t.unlocked ? t.name : `🔒 ${t.name}`;
      item.title = t.unlocked ? '' : `Откроется за достижение «${ach?.name}»: ${ach?.desc}`;
      item.append(thumb, cap);
      if (t.unlocked) item.onclick = async () => { await saveSettings({ table: t.id }); modals.settings(); };
      tableList.appendChild(item);
    }
    const backList = $('backList');
    for (const bk of p.backs) {
      const item = document.createElement('button');
      item.className = 'item' + (bk.id === p.settings.back ? ' active' : '') + (bk.unlocked ? '' : ' locked');
      item.appendChild(backEl(bk.id));
      const cap = document.createElement('span');
      cap.textContent = bk.unlocked ? bk.name : `🔒 ${bk.name}`;
      if (!bk.unlocked) {
        const ach = p.achievements.find(a => a.id === bk.achievement);
        item.title = bk.region ? 'Региональная — откроется при входе из этой страны' : ach && !ach.secret ? `За достижение «${ach.name}»: ${ach.desc}` : 'Секретное достижение';
      }
      item.appendChild(cap);
      if (bk.unlocked) item.onclick = async () => { await saveSettings({ back: bk.id }); modals.settings(); };
      backList.appendChild(item);
    }
    $('soundToggle').onchange = e => saveSettings({ sound: e.target.checked });
  },

  scores() { openModal(table.scoresHtml() + '<div class="row" style="margin-top:1rem;justify-content:flex-end"><button data-act="close">Закрыть</button></div>'); },
};
document.querySelectorAll('[data-open]').forEach(b => { b.onclick = () => modals[b.dataset.open](); });
$('btnSound').onclick = () => saveSettings({ sound: !soundOn() });

// ---------- вход ----------
let authMode = 'login';
document.querySelectorAll('.tab').forEach(t => {
  t.onclick = () => {
    authMode = t.dataset.tab;
    document.querySelectorAll('.tab').forEach(x => x.classList.toggle('active', x === t));
    $('authSubmit').textContent = authMode === 'login' ? 'Войти' : 'Зарегистрироваться';
    $('authForm').password.autocomplete = authMode === 'login' ? 'current-password' : 'new-password';
  };
});
$('authForm').onsubmit = async e => {
  e.preventDefault();
  const f = e.target;
  const r = await api(authMode === 'login' ? '/api/login' : '/api/register', { login: f.login.value, password: f.password.value, initData: tg?.initData });
  if (!r.ok) return toast(r.error);
  if (r.token) app.token = r.token;
  setProfile(r);
  connect();
};
$('btnLogout').onclick = async () => {
  if (tg && app.profile?.user.telegram && !(await ask('Выйти и отвязать Telegram от аккаунта? Автовход перестанет работать.', { ok: 'Выйти' }))) return;
  if (tg) await api('/api/telegram/unlink', {});
  await api('/api/logout', {});
  app.socket?.disconnect();
  location.reload();
};

// ---------- лобби ----------
const fmtDate = t => new Date(t).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

function renderMyGames() {
  const box = $('myGamesList');
  box.replaceChildren();
  $('myGamesPanel').classList.toggle('hidden', !app.myGames.length);
  for (const g of app.myGames) {
    const el = document.createElement('div');
    el.className = 'room';
    el.innerHTML = `<div class="info"><b></b><div class="players"></div></div>
      <span class="tag ${g.paused ? '' : 'playing'}">${g.paused ? 'отложена' : 'идёт без вас'}</span>`;
    el.querySelector('b').textContent = `${g.name} · раунд ${g.round}`;
    el.querySelector('.players').textContent = g.players.map(p => `${p.name} ${p.total}`).join(' · ') + ` — ${fmtDate(g.updated)}`;
    const go = document.createElement('button');
    go.className = 'primary';
    go.textContent = g.paused ? 'Продолжить' : 'Вернуться';
    go.onclick = () => emit('resumeGame', { roomId: g.id }).then(r => !r.ok && toast(r.error));
    el.appendChild(go);
    if (g.paused && g.manager) {
      const del = document.createElement('button');
      del.className = 'ghost danger';
      del.textContent = '✕';
      del.title = 'Удалить партию';
      del.onclick = async () => (await ask(`Удалить партию «${g.name}» навсегда?`, { ok: 'Удалить', danger: true })) &&
        emit('deleteGame', { roomId: g.id }).then(r => !r.ok && toast(r.error));
      el.appendChild(del);
    }
    box.appendChild(el);
  }
}

function renderLobby() {
  renderMyGames();
  const box = $('roomList');
  box.replaceChildren();
  const q = $('roomSearch').value.trim().toLowerCase();
  const free = $('roomFree').checked;
  const list = app.lobby.filter(r =>
    (!q || r.name.toLowerCase().includes(q) || r.players.some(p => p.toLowerCase().includes(q))) &&
    (!free || (r.status !== 'playing' && r.players.length < r.maxPlayers)));
  if (!app.lobby.length) box.innerHTML = '<p class="muted">Столов пока нет — создайте первый.</p>';
  else if (!list.length) box.innerHTML = '<p class="muted">Ничего не найдено.</p>';
  for (const r of list) {
    const el = document.createElement('div');
    el.className = 'room';
    const status = { waiting: 'набор', playing: 'идёт игра', finished: 'окончена' }[r.status];
    el.innerHTML = `<div class="info"><b></b><div class="players"></div></div><span class="tag ${r.status}">${status}</span><span class="muted small">${r.players.length}/${r.maxPlayers}</span>`;
    el.querySelector('b').textContent = r.name;
    el.querySelector('.players').textContent = r.players.join(', ');
    const b = document.createElement('button');
    b.textContent = 'Сесть';
    b.disabled = r.status === 'playing' || r.players.length >= r.maxPlayers;
    b.onclick = () => joinRoom(r.id);
    el.appendChild(b);
    box.appendChild(el);
  }
}
$('roomSearch').oninput = renderLobby;
$('roomFree').onchange = renderLobby;
$('btnPause').onclick = async () => (await ask('Отложить партию? Все вернутся в лобби, а продолжить можно будет из «Моих партий» с того же места.', { ok: 'Отложить' })) &&
  emit('pauseGame').then(r => !r.ok && toast(r.error));

$('createForm').onsubmit = async e => {
  e.preventDefault();
  const f = e.target;
  const r = await emit('createRoom', { name: f.name.value, maxPlayers: Number(f.maxPlayers.value) });
  if (!r.ok) toast(r.error);
};
async function joinRoom(roomId) {
  const r = await emit('joinRoom', { roomId });
  if (!r.ok) toast(r.error);
}

// ---------- ожидание ----------
function renderWait(room) {
  $('waitTitle').textContent = room.name;
  $('inviteLink').value = `${location.origin}/?room=${room.id}`;
  const list = $('waitMembers');
  list.replaceChildren();
  for (const m of room.members) {
    const li = document.createElement('li');
    li.innerHTML = `<span class="grow"></span>${m.bot ? `<span class="tag bot">бот · ${esc(levelName(m.level))}</span>` : ''}${m.id === room.hostId ? '<span class="tag">создатель</span>' : ''}${!m.online ? '<span class="tag off">не в сети</span>' : ''}`;
    li.querySelector('.grow').innerHTML = playerHtml(m.name, m.bot ? null : room.flair?.[m.id]);
    if (room.manager && m.id !== room.me) {
      const b = document.createElement('button');
      b.className = 'ghost danger';
      b.textContent = '✕';
      b.title = 'Убрать из-за стола';
      b.onclick = () => emit('removeMember', { memberId: m.id }).then(r => !r.ok && toast(r.error));
      li.appendChild(b);
    }
    list.appendChild(li);
  }
  const full = room.members.length >= room.maxPlayers;
  $('botControls').classList.toggle('hidden', !room.manager);
  $('btnAddBot').disabled = full;
  $('btnStart').classList.toggle('hidden', !room.manager);
  $('btnStart').disabled = room.members.length < 2;
  $('waitHint').textContent = room.manager ? `Игроков: ${room.members.length}/${room.maxPlayers}. Можно добавить ботов.` : 'Ждём, когда создатель стола начнёт игру.';
}
$('btnCopy').onclick = () => { navigator.clipboard?.writeText($('inviteLink').value); toast('Ссылка скопирована'); };
$('botLevel').onchange = e => localStorage.setItem('botLevel', e.target.value);
$('btnAddBot').onclick = () => emit('addBot', { level: Number($('botLevel').value) }).then(r => !r.ok && toast(r.error));
$('btnStart').onclick = () => emit('startGame').then(r => !r.ok && toast(r.error));
$('btnLeave').onclick = () => emit('leaveRoom').then(r => !r.ok && toast(r.error));

// ---------- чат ----------
function renderChat(room) {
  const log = $('chatLog');
  log.innerHTML = room.chat.map(m => `<div><b>${esc(m.name)}:</b> ${esc(m.text)}</div>`).join('');
  log.scrollTop = log.scrollHeight;
  const open = !$('chat').classList.contains('hidden');
  if (open) app.chatSeen = room.chat.length;
  const unread = room.chat.length - app.chatSeen;
  $('chatBadge').textContent = unread;
  $('chatBadge').classList.toggle('hidden', unread <= 0);
}
$('btnChat').onclick = () => { $('chat').classList.toggle('hidden'); if (app.room) renderChat(app.room); };
$('chatClose').onclick = () => $('chat').classList.add('hidden');
$('chatForm').onsubmit = async e => {
  e.preventDefault();
  const t = $('chatText').value.trim();
  if (!t) return;
  $('chatText').value = '';
  const r = await emit('chat', { text: t });
  if (!r.ok) toast(r.error);
};

// ---------- игра ----------
const table = createTable({ emit, toast, openModal, levels: () => app.profile?.botLevels || [] });

const LEFT_MESSAGES = {
  paused: 'Партия отложена — продолжить можно из «Моих партий»',
  removed: 'Вас убрали из-за стола (или заменили ботом)',
  deleted: 'Стол удалён',
  left: 'Вы вышли из-за стола',
};

function onRoom(room, reason) {
  const wasIn = !!app.room;
  app.room = room;
  if (!room) {
    $('chat').classList.add('hidden');
    closeModal();
    if (wasIn) toast(LEFT_MESSAGES[reason] || 'Вы больше не за столом');
    show('scrLobby');
    renderLobby();
    return;
  }
  if (!wasIn) app.chatSeen = room.chat.length;
  renderChat(room);
  if (room.game && room.game.you != null) {
    $('btnPause').classList.toggle('hidden', !room.manager || room.game.finished);
    show('scrGame');
    table.update(room);
  } else {
    show('scrWait');
    renderWait(room);
  }
}

// ---------- соединение ----------
function connect() {
  $('loadingText').textContent = 'Подключение…';
  app.socket?.disconnect();
  // eslint-disable-next-line no-undef
  const socket = io({ transports: ['websocket', 'polling'], auth: app.token ? { token: app.token } : {} });
  app.socket = socket;
  socket.on('connect', async () => {
    $('loading').classList.add('hidden');
    if (!app.room) show('scrLobby');
    const roomId = new URLSearchParams(location.search).get('room');
    if (roomId) {
      history.replaceState(null, '', '/');
      const r = await emit('joinRoom', { roomId });
      if (!r.ok) toast(r.error);
    }
  });
  socket.on('disconnect', reason => {
    if (reason === 'io client disconnect') return;
    $('loadingText').textContent = 'Связь потеряна, переподключаемся…';
    $('loading').classList.remove('hidden');
  });
  socket.on('connect_error', err => {
    if (err.message === 'unauthorized') { socket.disconnect(); $('loading').classList.add('hidden'); show('scrAuth'); }
  });
  socket.on('lobby', list => { app.lobby = list; if (!app.room) renderLobby(); });
  socket.on('room', onRoom);
  socket.on('myGames', list => { app.myGames = list; if (!app.room) renderMyGames(); });
  socket.on('notice', n => { play('unlock'); notice(esc(n.text)); api('/api/notices/seen', { upTo: n.id }); });
  socket.on('unlocked', a => {
    play('unlock');
    notice(`<b>Достижение получено:</b> ${esc(a.name)}<div class="small muted">${esc(a.desc)}</div>`);
  });
}

// ---------- старт ----------
(async () => {
  if (tg) {
    const t = await api('/api/telegram', { initData: tg.initData });
    if (t.ok && t.user) { app.token = t.token; setProfile(t); connect(); return; }
    $('tgHint').classList.remove('hidden');
    if (t.suggestedLogin) $('authForm').login.value = t.suggestedLogin.slice(0, 20);
    if (!t.ok) toast(t.error);
    $('loading').classList.add('hidden');
    show('scrAuth');
    return;
  }
  const r = await api('/api/me');
  if (r.ok && r.user) { setProfile(r); connect(); }
  else { $('loading').classList.add('hidden'); show('scrAuth'); }
})();
