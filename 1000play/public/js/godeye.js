// Панель администратора God Eye: все столы и руки в реальном времени, игроки, история.
import { setCatalog, applySettings, cardEl } from './cards.js';
import { esc } from './table.js';
import { ask } from './dialog.js';

const $ = id => document.getElementById(id);
const state = { rooms: new Map(), users: [], history: [], socket: null };

let toastTimer;
function toast(t) {
  $('toast').textContent = t;
  $('toast').classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.add('hidden'), 3500);
}

async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return res.json().catch(() => ({ ok: false, error: 'Сервер недоступен' }));
}

const emit = (ev, p = {}) => new Promise(r => state.socket.timeout(10000).emit(ev, p, (err, res) => r(err ? { ok: false, error: 'Нет ответа' } : res)));
async function act(ev, p) { const r = await emit(ev, p); if (!r.ok) toast(r.error); return r; }

// ---------- отрисовка ----------
function renderRooms() {
  const box = $('tabRooms');
  box.replaceChildren();
  if (!state.rooms.size) box.innerHTML = '<div class="panel muted">Столов нет</div>';
  for (const room of state.rooms.values()) {
    const g = room.game;
    const el = document.createElement('div');
    el.className = 'panel god-room';
    const st = g?.state;
    el.innerHTML = `<h2><span></span>
      <span class="tag">${g ? (g.finished ? 'окончена' : `раунд ${g.round}`) : 'набор'}</span>
      ${st ? `<span class="muted small">колода ${st.deck} · мост ${st.bridge.length} · ходит ${esc(g.players[st.turn].name)}</span>` : ''}
      <span class="grow"></span></h2><div class="players"></div><div class="meld-line"></div>`;
    el.querySelector('h2 span').textContent = room.name;
    const head = el.querySelector('h2');
    if (g) {
      const end = document.createElement('button');
      end.textContent = 'Завершить партию';
      end.onclick = async () => (await ask('Завершить партию без результата?', { ok: 'Завершить', danger: true })) && act('god:endGame', { roomId: room.id });
      head.appendChild(end);
    }
    const del = document.createElement('button');
    del.className = 'danger';
    del.textContent = 'Удалить стол';
    del.onclick = async () => (await ask(`Удалить стол «${room.name}»?`, { ok: 'Удалить', danger: true })) && act('god:deleteRoom', { roomId: room.id });
    head.appendChild(del);

    const players = el.querySelector('.players');
    const list = g ? g.players.map((p, seat) => ({ ...p, seat })) : room.members;
    for (const p of list) {
      const m = room.members.find(x => x.id === p.id);
      const row = document.createElement('div');
      row.className = 'god-player';
      row.innerHTML = `<div class="who"><b></b> ${p.bot ? '<span class="tag bot">бот</span>' : ''}${m && !m.online && !p.bot ? '<span class="tag off">не в сети</span>' : ''}${p.out ? '<span class="tag">выбыл</span>' : ''}
        ${g ? `<div class="small muted">очки: ${p.total} · ${p.opened ? 'открыт' : 'не открыт'}</div>` : ''}</div><div class="cards"></div>`;
      row.querySelector('b').textContent = p.name;
      for (const c of p.hand || []) row.querySelector('.cards').appendChild(cardEl(c));
      if (g && !g.finished) {
        const inp = document.createElement('input');
        inp.type = 'number';
        inp.value = p.total;
        const set = document.createElement('button');
        set.textContent = 'Задать очки';
        set.onclick = () => act('god:setTotal', { roomId: room.id, seat: p.seat, total: Number(inp.value) });
        row.append(inp, set);
      }
      const kick = document.createElement('button');
      kick.className = 'ghost danger';
      kick.textContent = 'Исключить';
      kick.onclick = async () => (await ask(`Исключить ${p.name}?`, { ok: 'Исключить', danger: true })) && act('god:kick', { roomId: room.id, memberId: p.id });
      row.appendChild(kick);
      players.appendChild(row);
    }
    const melds = el.querySelector('.meld-line');
    for (const md of st?.melds || []) {
      const grp = document.createElement('div');
      grp.className = 'grp';
      grp.title = `${g.players[md.owner].name}: ${md.value}`;
      md.slots.forEach(s => grp.appendChild(cardEl(s.card, { as: s.card.joker ? s.as : null })));
      melds.appendChild(grp);
    }
    box.appendChild(el);
  }
}

function renderUsers() {
  const rows = state.users.map(u => `<tr><td>${esc(u.login)}</td><td>${u.country || ''}</td><td>${u.games ?? 0}</td><td>${u.wins ?? 0}</td><td>${u.points ?? 0}</td>
    <td>${new Date(u.created_at).toLocaleDateString('ru-RU')}</td>
    <td><button data-pass="${u.id}" class="ghost" title="Выдать временный пароль">Новый пароль</button>
      <button data-ban="${u.id}" data-v="${u.banned ? 0 : 1}" class="${u.banned ? '' : 'danger'}">${u.banned ? 'Разблокировать' : 'Заблокировать'}</button></td></tr>`).join('');
  $('tabUsers').innerHTML = `<div class="panel"><h2>Игроки (${state.users.length})</h2><table class="grid">
    <tr><th>Логин</th><th>Страна</th><th>Партии</th><th>Победы</th><th>Очки</th><th>С нами с</th><th></th></tr>${rows}</table></div>`;
  $('tabUsers').querySelectorAll('[data-pass]').forEach(b => {
    b.onclick = async () => {
      const login = b.closest('tr')?.querySelector('td')?.textContent?.trim() || '';
      if (!confirm(`Выдать игроку ${login} временный пароль? Старый перестанет работать.`)) return;
      const r = await act('god:password', { userId: Number(b.dataset.pass) });
      if (r.ok) prompt(`Временный пароль для ${login} — передайте игроку (потом он сменит его через «Забыли пароль?» или войдёт с ним):`, r.password);
    };
  });
  $('tabUsers').querySelectorAll('[data-ban]').forEach(b => {
    b.onclick = async () => {
      const r = await act('god:ban', { userId: Number(b.dataset.ban), banned: b.dataset.v === '1' });
      if (r.ok) refresh();
    };
  });
}

function renderHistory() {
  const rows = state.history.map(h => `<tr><td>${new Date(h.finished_at).toLocaleString('ru-RU')}</td><td>${esc(h.room)}</td><td>${h.rounds}</td>
    <td>${h.summary.players.map(p => `${esc(p.name)}: ${p.total}`).join(', ')}</td><td>${h.summary.winners.map(esc).join(', ')}</td></tr>`).join('');
  $('tabHistory').innerHTML = `<div class="panel"><h2>История партий</h2><table class="grid">
    <tr><th>Когда</th><th>Стол</th><th>Раунды</th><th>Счёт</th><th>Победа</th></tr>${rows || '<tr><td colspan="5">Пусто</td></tr>'}</table></div>`;
}

async function refresh() {
  const r = await emit('god:state');
  if (!r.ok) return toast(r.error);
  state.rooms = new Map(r.rooms.map(x => [x.id, x]));
  state.users = r.users;
  state.history = r.history;
  renderRooms(); renderUsers(); renderHistory();
}

document.querySelectorAll('[data-tab]').forEach(b => {
  b.onclick = () => {
    for (const t of ['rooms', 'users', 'history']) $('tab' + t[0].toUpperCase() + t.slice(1)).classList.toggle('hidden', t !== b.dataset.tab);
    refresh();
  };
});

// ---------- вход ----------
async function start(profile) {
  if (!profile.user.admin) { toast('Нет доступа'); return showLogin(); }
  setCatalog({ decks: profile.decks, backs: profile.backs });
  applySettings(profile.settings);
  $('gLogin').classList.add('hidden');
  $('gMain').classList.remove('hidden');
  // eslint-disable-next-line no-undef
  state.socket = io();
  state.socket.on('connect', refresh);
  state.socket.on('god:room', room => { state.rooms.set(room.id, room); renderRooms(); });
  state.socket.on('god:removed', id => { state.rooms.delete(id); renderRooms(); });
}

function showLogin() {
  $('gLogin').classList.remove('hidden');
  const setup = new URLSearchParams(location.search).get('setup');
  $('gSetupForm').classList.toggle('hidden', !setup);
  $('gLoginForm').classList.toggle('hidden', !!setup);
  $('gSetupForm').onsubmit = async e => {
    e.preventDefault();
    const r = await api('/api/admin-setup', { token: setup, password: e.target.password.value });
    if (!r.ok) return toast(r.error);
    history.replaceState(null, '', '/godeye');
    start(r);
  };
}

$('gLoginForm').onsubmit = async e => {
  e.preventDefault();
  const r = await api('/api/login', { login: e.target.login.value, password: e.target.password.value });
  if (!r.ok) return toast(r.error);
  start(r);
};

(async () => {
  const r = await api('/api/me');
  if (r.ok && r.user?.admin) start(r); else showLogin();
})();
