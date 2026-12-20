'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const E = require('./engine');

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const ADMIN_LOGIN = 'God Eye';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const ADMIN_PATH = process.env.ADMIN_PATH || '/godeye';

fs.mkdirSync(DATA_DIR, { recursive: true });
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');

// ---------------- Хранилище ----------------
// rooms: id -> { id, name, hostId, maxPlayers, jokers, members:[{id,name}], game, created, chat:[] }
// users: token -> { id, name }
let rooms = new Map();
let users = new Map();
let history = [];

function load() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    rooms = new Map(s.rooms.map(r => [r.id, r]));
    users = new Map(s.users);
  } catch { /* первый запуск */ }
  try { history = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8')); } catch { history = []; }
}
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = STATE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ rooms: [...rooms.values()], users: [...users] }));
    fs.renameSync(tmp, STATE_FILE);
    fs.writeFileSync(HISTORY_FILE, JSON.stringify(history.slice(-500), null, 1));
  }, 300);
}
load();

const uid = () => crypto.randomBytes(9).toString('base64url');
const cleanName = s => String(s || '').replace(/[<>]/g, '').trim().slice(0, 20);

// ---------------- HTTP ----------------
const app = express();
app.disable('x-powered-by');
app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'] }));
app.get(ADMIN_PATH, (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'admin.html')));
app.get('/healthz', (req, res) => res.json({ ok: true, rooms: rooms.size }));

const server = http.createServer(app);
const io = new Server(server, { pingInterval: 20000, pingTimeout: 30000 });

// ---------------- Рассылка ----------------
const online = new Map(); // userId -> Set(socketId)

function lobbyList() {
  return [...rooms.values()].map(r => ({
    id: r.id, name: r.name, players: r.members.map(m => m.name), maxPlayers: r.maxPlayers,
    status: r.game ? (r.game.finished ? 'finished' : 'playing') : 'waiting',
  }));
}
function pushLobby() { io.to('lobby').emit('lobby', lobbyList()); }

function roomPayload(room, userId) {
  const seat = room.game ? room.game.players.findIndex(p => p.id === userId) : -1;
  return {
    id: room.id, name: room.name, hostId: room.hostId, maxPlayers: room.maxPlayers, jokers: room.jokers,
    members: room.members.map(m => ({ ...m, online: online.has(m.id) })),
    chat: room.chat.slice(-50),
    game: room.game ? E.view(room.game, seat >= 0 ? seat : -1) : null,
  };
}

function pushRoom(room) {
  for (const m of room.members) io.to('u:' + m.id).emit('room', roomPayload(room, m.id));
  io.to('god').emit('godRoom', godRoom(room));
  save();
}

function godRoom(room) {
  return {
    id: room.id, name: room.name, created: room.created,
    members: room.members.map(m => ({ ...m, online: online.has(m.id) })),
    game: room.game ? E.view(room.game, 'god') : null,
  };
}

function recordFinished(room) {
  const g = room.game;
  if (!g || !g.finished || room.recorded) return;
  room.recorded = true;
  history.push({
    room: room.name, date: new Date().toISOString(), rounds: g.round,
    players: g.players.map(p => ({ name: p.name, total: p.total })),
    winners: g.winners.map(i => g.players[i].name),
  });
}

// ---------------- Сокеты ----------------
io.on('connection', socket => {
  let user = null;
  let isGod = false;

  const reply = (cb, data) => typeof cb === 'function' && cb(data);
  const guard = fn => (...args) => {
    const cb = typeof args[args.length - 1] === 'function' ? args.pop() : null;
    try { const r = fn(...args); reply(cb, { ok: true, ...(r || {}) }); }
    catch (e) {
      if (!(e instanceof E.GameError) && !e.user) console.error(e);
      reply(cb, { ok: false, error: e.message || 'Ошибка' });
    }
  };
  const err = m => { const e = new Error(m); e.user = true; throw e; };
  const needUser = () => user || err('Сначала представьтесь');
  const myRoom = () => [...rooms.values()].find(r => r.members.some(m => m.id === user?.id));

  socket.on('hello', guard(({ token, name } = {}) => {
    if (token && users.has(token)) user = users.get(token);
    else {
      const n = cleanName(name);
      if (!n) err('Введите имя');
      if (n.toLowerCase() === ADMIN_LOGIN.toLowerCase()) err('Это имя зарезервировано');
      token = uid();
      user = { id: uid(), name: n };
      users.set(token, user);
      save();
    }
    if (name && cleanName(name) && cleanName(name) !== user.name && cleanName(name).toLowerCase() !== ADMIN_LOGIN.toLowerCase()) {
      user.name = cleanName(name);
    }
    socket.join('u:' + user.id);
    socket.join('lobby');
    if (!online.has(user.id)) online.set(user.id, new Set());
    online.get(user.id).add(socket.id);
    socket.emit('lobby', lobbyList());
    const r = myRoom();
    if (r) pushRoom(r);
    return { token, user };
  }));

  socket.on('createRoom', guard(({ name, maxPlayers, jokers } = {}) => {
    needUser();
    if (myRoom()) err('Вы уже в комнате');
    const room = {
      id: uid(), name: cleanName(name) || `Стол ${user.name}`, hostId: user.id,
      maxPlayers: Math.min(8, Math.max(2, Number(maxPlayers) || 4)),
      jokers: [2, 4, 6].includes(Number(jokers)) ? Number(jokers) : 4,
      members: [{ id: user.id, name: user.name }], game: null, created: Date.now(), chat: [],
    };
    rooms.set(room.id, room);
    pushRoom(room); pushLobby();
    return { roomId: room.id };
  }));

  socket.on('joinRoom', guard(({ roomId } = {}) => {
    needUser();
    const room = rooms.get(roomId) || err('Комната не найдена');
    const cur = myRoom();
    if (cur && cur.id !== room.id) err('Сначала выйдите из текущей комнаты');
    if (!room.members.some(m => m.id === user.id)) {
      if (room.game) err('Игра уже идёт');
      if (room.members.length >= room.maxPlayers) err('Комната заполнена');
      room.members.push({ id: user.id, name: user.name });
    }
    pushRoom(room); pushLobby();
  }));

  socket.on('leaveRoom', guard(() => {
    needUser();
    const room = myRoom() || err('Вы не в комнате');
    if (room.game && !room.game.finished) err('Игра идёт — выйти можно после её окончания');
    room.members = room.members.filter(m => m.id !== user.id);
    socket.emit('room', null);
    if (room.members.length === 0) rooms.delete(room.id);
    else {
      if (room.hostId === user.id) room.hostId = room.members[0].id;
      pushRoom(room);
    }
    pushLobby(); save();
  }));

  socket.on('startGame', guard(() => {
    needUser();
    const room = myRoom() || err('Вы не в комнате');
    if (room.hostId !== user.id) err('Начать игру может только создатель стола');
    if (room.game && !room.game.finished) err('Игра уже идёт');
    if (room.members.length < 2) err('Нужно минимум 2 игрока');
    room.game = E.newGame(room.members, { jokers: room.jokers });
    room.recorded = false;
    E.startRound(room.game);
    pushRoom(room); pushLobby();
  }));

  socket.on('nextRound', guard(() => {
    needUser();
    const room = myRoom() || err('Вы не в комнате');
    const g = room.game || err('Игра не начата');
    if (!g.state?.roundOver) err('Раунд ещё идёт');
    if (g.finished) err('Партия окончена');
    E.startRound(g);
    pushRoom(room);
  }));

  // Игровые действия
  const act = fn => guard((payload = {}) => {
    needUser();
    const room = myRoom() || err('Вы не в комнате');
    const g = room.game || err('Игра не начата');
    const r = fn(g, payload);
    if (g.finished) { recordFinished(room); pushLobby(); }
    pushRoom(room);
    return r;
  });
  socket.on('draw', act(g => { E.drawDeck(g, user.id); }));
  socket.on('takeBridge', act((g, { index }) => { E.takeBridge(g, user.id, index); }));
  socket.on('meld', act((g, { groups }) => { E.meld(g, user.id, groups); }));
  socket.on('addToMeld', act((g, { meldId, cards }) => { E.addToMeld(g, user.id, meldId, cards); }));
  socket.on('discard', act((g, { card }) => { E.discard(g, user.id, card); }));

  socket.on('chat', guard(({ text } = {}) => {
    needUser();
    const room = myRoom() || err('Вы не в комнате');
    const t = String(text || '').trim().slice(0, 300);
    if (!t) return;
    room.chat.push({ name: user.name, text: t, at: Date.now() });
    room.chat = room.chat.slice(-100);
    pushRoom(room);
  }));

  // ---------------- Администратор «God Eye» ----------------
  socket.on('godLogin', guard(({ login, password } = {}) => {
    if (!ADMIN_PASSWORD) err('Пароль администратора не задан на сервере (ADMIN_PASSWORD)');
    const ok = login === ADMIN_LOGIN &&
      crypto.timingSafeEqual(crypto.createHash('sha256').update(String(password)).digest(),
        crypto.createHash('sha256').update(ADMIN_PASSWORD).digest());
    if (!ok) err('Неверный логин или пароль');
    isGod = true;
    socket.join('god');
    return { rooms: [...rooms.values()].map(godRoom), history: history.slice(-100).reverse(), users: users.size };
  }));
  const god = fn => guard((p = {}) => { if (!isGod) err('Нет доступа'); return fn(p); });
  socket.on('godDeleteRoom', god(({ roomId }) => {
    const room = rooms.get(roomId) || err('Нет комнаты');
    rooms.delete(roomId);
    for (const m of room.members) io.to('u:' + m.id).emit('room', null);
    io.to('god').emit('godRemoved', roomId);
    pushLobby(); save();
  }));
  socket.on('godKick', god(({ roomId, userId }) => {
    const room = rooms.get(roomId) || err('Нет комнаты');
    if (room.game && !room.game.finished) err('Во время игры исключить нельзя — завершите или удалите стол');
    room.members = room.members.filter(m => m.id !== userId);
    io.to('u:' + userId).emit('room', null);
    if (room.hostId === userId && room.members[0]) room.hostId = room.members[0].id;
    pushRoom(room); pushLobby();
  }));
  socket.on('godEndGame', god(({ roomId }) => {
    const room = rooms.get(roomId) || err('Нет комнаты');
    if (!room.game) err('Игра не идёт');
    room.game = null;
    pushRoom(room); pushLobby();
  }));

  socket.on('disconnect', () => {
    if (!user) return;
    const set = online.get(user.id);
    if (set) { set.delete(socket.id); if (!set.size) online.delete(user.id); }
    const r = myRoom();
    if (r) pushRoom(r);
  });
});

// Чистка: пустые и давно неактивные комнаты без игры (старше суток).
setInterval(() => {
  const now = Date.now();
  for (const r of rooms.values()) {
    const idle = !r.members.some(m => online.has(m.id));
    if (idle && now - r.created > 24 * 3600e3 && (!r.game || r.game.finished)) rooms.delete(r.id);
  }
  pushLobby(); save();
}, 3600e3).unref();

server.listen(PORT, () => console.log(`1000play: http://localhost:${PORT}  (админка: ${ADMIN_PATH})`));
