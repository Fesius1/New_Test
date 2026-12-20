// Столы: лобби, рассадка, боты, игровые действия, панель God Eye.
import crypto from 'node:crypto';
import * as E from './engine.js';
import { botStep, BOT_LEVELS, DEFAULT_LEVEL } from './bot/index.js';
import { processEvents } from './achievements.js';
import { roomStore, history, users as usersDb } from './db.js';
import { isAdmin } from './auth.js';
import { config } from './config.js';

const BOT_NAMES = ['Анна', 'Борис', 'Вера', 'Глеб', 'Дарья', 'Егор', 'Жанна', 'Захар', 'Ирина', 'Кирилл', 'Лена', 'Марк'];
const uid = () => crypto.randomBytes(8).toString('base64url');
const cleanText = (s, max) => String(s ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, max);

class RoomError extends Error {}
const fail = m => { throw new RoomError(m); };

export function createRooms(io) {
  /** @type {Map<string, any>} */
  const rooms = new Map(roomStore.all().map(r => [r.id, r]));
  const botTimers = new Map();
  const online = new Map(); // userId -> число сокетов

  const memberId = userId => `u:${userId}`;
  const userIdOf = (game, seat) => {
    const p = game.players[seat];
    return p && !p.bot && p.id.startsWith('u:') ? Number(p.id.slice(2)) : null;
  };
  const roomOfUser = userId => [...rooms.values()].find(r => r.members.some(m => m.id === memberId(userId)));
  const isOnline = m => m.bot || online.has(Number(m.id.slice(2)));

  /** Кто управляет столом: создатель, а если он не в сети — первый человек в сети. */
  function managerId(room) {
    const host = room.members.find(m => m.id === room.hostId);
    if (host && isOnline(host)) return host.id;
    return room.members.find(m => !m.bot && isOnline(m))?.id ?? room.hostId;
  }

  // ---------- рассылка ----------
  const lobby = () => [...rooms.values()].map(r => ({
    id: r.id, name: r.name, maxPlayers: r.maxPlayers,
    players: r.members.map(m => m.name),
    status: r.game ? (r.game.finished ? 'finished' : 'playing') : 'waiting',
  }));

  function payload(room, uidNum) {
    const me = memberId(uidNum);
    const seat = room.game ? room.game.players.findIndex(p => p.id === me) : -1;
    return {
      id: room.id, name: room.name, maxPlayers: room.maxPlayers,
      hostId: room.hostId, manager: managerId(room) === me, me,
      members: room.members.map(m => ({ id: m.id, name: m.name, bot: m.bot, level: m.level, online: isOnline(m) })),
      chat: room.chat.slice(-60),
      game: room.game ? E.view(room.game, seat) : null,
    };
  }

  const godView = room => ({
    id: room.id, name: room.name, created: room.created, hostId: room.hostId,
    members: room.members.map(m => ({ id: m.id, name: m.name, bot: m.bot, level: m.level, online: isOnline(m) })),
    game: room.game ? E.view(room.game, 'god') : null,
  });

  let lobbyTimer = null;
  function pushLobby() {
    clearTimeout(lobbyTimer);
    lobbyTimer = setTimeout(() => io.to('lobby').emit('lobby', lobby()), 50);
  }

  function push(room) {
    for (const m of room.members) if (!m.bot) io.to('user:' + m.id.slice(2)).emit('room', payload(room, Number(m.id.slice(2))));
    io.to('god').emit('god:room', godView(room));
    roomStore.save(room);
    scheduleBot(room);
  }

  function drop(room) {
    clearTimeout(botTimers.get(room.id));
    rooms.delete(room.id);
    roomStore.delete(room.id);
    for (const m of room.members) if (!m.bot) io.to('user:' + m.id.slice(2)).emit('room', null);
    io.to('god').emit('god:removed', room.id);
    pushLobby();
  }

  // ---------- после каждого игрового изменения ----------
  function afterGameChange(room) {
    const g = room.game;
    if (!g) return;
    const events = E.drainEvents(g);
    const unlocked = processEvents(g, events, seat => userIdOf(g, seat));
    for (const u of unlocked) io.to('user:' + u.userId).emit('unlocked', u.achievement);
    if (g.finished && !room.recorded) {
      room.recorded = true;
      history.add(room.name, g.round, {
        players: g.players.map(p => ({ name: p.name, total: p.total, bot: p.bot, out: p.out })),
        winners: g.winners.map(i => g.players[i].name),
        rounds: g.rounds,
      });
      pushLobby();
    }
  }

  // ---------- боты ----------
  function scheduleBot(room) {
    clearTimeout(botTimers.get(room.id));
    const g = room.game;
    const st = g?.state;
    if (!g || g.finished || !st || st.roundOver || !g.players[st.turn].bot) return;
    botTimers.set(room.id, setTimeout(() => {
      if (rooms.get(room.id) !== room || room.game !== g) return;
      try { botStep(g, g.state.turn); }
      catch (e) { console.error('[bot]', e); return; }
      afterGameChange(room);
      push(room);
    }, config.botDelayMs));
  }

  const botLevel = level => (BOT_LEVELS.some(l => l.level === Number(level)) ? Number(level) : DEFAULT_LEVEL);

  function botName(room) {
    const taken = new Set([...room.members.map(m => m.name), ...(room.game?.players.map(p => p.name) || [])]);
    const free = BOT_NAMES.filter(n => !taken.has('Бот ' + n));
    return 'Бот ' + (free[Math.floor(Math.random() * free.length)] || uid().slice(0, 4));
  }

  // ---------- проверки ----------
  function mine(user) { return roomOfUser(user.id) || fail('Вы не за столом'); }
  function managed(user) {
    const room = mine(user);
    if (managerId(room) !== memberId(user.id)) fail('Это может только управляющий столом');
    return room;
  }
  const gameOf = room => room.game || fail('Игра не начата');

  // ---------- действия игроков ----------
  const actions = {
    createRoom(user, { name, maxPlayers } = {}) {
      if (roomOfUser(user.id)) fail('Вы уже за столом');
      const room = {
        id: uid(), name: cleanText(name, 24) || `Стол ${user.login}`,
        hostId: memberId(user.id), maxPlayers: Math.min(8, Math.max(2, Number(maxPlayers) || 4)),
        members: [{ id: memberId(user.id), name: user.login, bot: false }],
        game: null, chat: [], created: Date.now(), recorded: false,
      };
      rooms.set(room.id, room);
      push(room); pushLobby();
      return { roomId: room.id };
    },

    joinRoom(user, { roomId } = {}) {
      const room = rooms.get(roomId) || fail('Стол не найден');
      const cur = roomOfUser(user.id);
      if (cur && cur !== room) fail('Сначала выйдите из-за текущего стола');
      if (!cur) {
        if (room.game && !room.game.finished) fail('Игра уже идёт');
        if (room.members.length >= room.maxPlayers) fail('Стол заполнен');
        room.members.push({ id: memberId(user.id), name: user.login, bot: false });
      }
      push(room); pushLobby();
    },

    leaveRoom(user) {
      const room = mine(user);
      if (room.game && !room.game.finished) fail('Идёт партия — выйти можно после её окончания');
      room.members = room.members.filter(m => m.id !== memberId(user.id));
      io.to('user:' + user.id).emit('room', null);
      if (!room.members.some(m => !m.bot)) return drop(room);
      if (room.hostId === memberId(user.id)) room.hostId = room.members.find(m => !m.bot).id;
      push(room); pushLobby();
    },

    addBot(user, { level } = {}) {
      const room = managed(user);
      if (room.game && !room.game.finished) fail('Идёт партия');
      if (room.members.length >= room.maxPlayers) fail('Стол заполнен');
      room.members.push({ id: 'bot:' + uid(), name: botName(room), bot: true, level: botLevel(level) });
      push(room); pushLobby();
    },

    removeMember(user, { memberId: id } = {}) {
      const room = managed(user);
      if (room.game && !room.game.finished) fail('Идёт партия');
      if (id === memberId(user.id)) fail('Чтобы уйти, нажмите «Выйти»');
      const m = room.members.find(x => x.id === id) || fail('Нет такого игрока');
      room.members = room.members.filter(x => x !== m);
      if (!m.bot) io.to('user:' + m.id.slice(2)).emit('room', null);
      push(room); pushLobby();
    },

    startGame(user) {
      const room = managed(user);
      if (room.game && !room.game.finished) fail('Игра уже идёт');
      if (room.members.length < 2) fail('Нужно минимум 2 игрока');
      room.game = E.newGame(room.members);
      room.game.startedAt = Date.now();
      room.recorded = false;
      E.startRound(room.game);
      afterGameChange(room);
      push(room); pushLobby();
    },

    nextRound(user) {
      const room = mine(user);
      const g = gameOf(room);
      if (!g.state?.roundOver) fail('Раунд ещё идёт');
      E.startRound(g);
      afterGameChange(room);
      push(room);
    },

    /** Отключившийся игрок: заменить ботом или продолжить без него. */
    replaceWithBot(user, { seat, level } = {}) {
      const room = managed(user);
      const g = gameOf(room);
      const p = g.players[seat] || fail('Нет такого игрока');
      if (p.bot) fail('Это уже бот');
      const name = botName(room);
      const humanId = p.id;
      E.replaceWithBot(g, seat, name, botLevel(level));
      p.id = 'bot:' + uid();
      const m = room.members.find(x => x.id === humanId);
      if (m) Object.assign(m, { id: p.id, bot: true, name, level: p.level });
      if (room.hostId === humanId) room.hostId = room.members.find(x => !x.bot)?.id ?? room.hostId;
      io.to('user:' + humanId.slice(2)).emit('room', null);
      afterGameChange(room);
      push(room);
    },

    continueWithout(user, { seat } = {}) {
      const room = managed(user);
      const g = gameOf(room);
      if (!g.players[seat]) fail('Нет такого игрока');
      E.removePlayer(g, seat);
      afterGameChange(room);
      push(room);
    },

    // ---- ходы ----
    draw: (user) => play(user, (g, id) => E.drawDeck(g, id)),
    takeBridge: (user, { index } = {}) => play(user, (g, id) => E.takeBridge(g, id, index)),
    meld: (user, { groups } = {}) => play(user, (g, id) => E.meld(g, id, groups)),
    addToMeld: (user, { meldId, low, high } = {}) => play(user, (g, id) => E.addToMeld(g, id, meldId, { low, high })),
    swapJoker: (user, { meldId, jokerId, cardId } = {}) => play(user, (g, id) => E.swapJoker(g, id, meldId, jokerId, cardId)),
    discard: (user, { cardId } = {}) => play(user, (g, id) => E.discard(g, id, cardId)),

    chat(user, { text } = {}) {
      const room = mine(user);
      const t = cleanText(text, 300);
      if (!t) return;
      room.chat.push({ name: user.login, text: t, at: Date.now() });
      room.chat = room.chat.slice(-100);
      push(room);
    },
  };

  function play(user, fn) {
    const room = mine(user);
    const g = gameOf(room);
    if (g.finished) fail('Партия окончена');
    fn(g, memberId(user.id));
    afterGameChange(room);
    push(room);
  }

  // ---------- панель God Eye ----------
  const god = {
    'god:state': () => ({
      rooms: [...rooms.values()].map(godView),
      users: usersDb.list(),
      history: history.list(100),
    }),
    'god:deleteRoom': ({ roomId }) => drop(rooms.get(roomId) || fail('Нет стола')),
    'god:endGame': ({ roomId }) => {
      const room = rooms.get(roomId) || fail('Нет стола');
      room.game = null;
      push(room); pushLobby();
    },
    'god:kick': ({ roomId, memberId: id }) => {
      const room = rooms.get(roomId) || fail('Нет стола');
      const g = room.game;
      const seat = g ? g.players.findIndex(p => p.id === id) : -1;
      if (g && !g.finished && seat >= 0 && !g.players[seat].out) E.removePlayer(g, seat);
      room.members = room.members.filter(m => m.id !== id);
      if (id.startsWith('u:')) io.to('user:' + id.slice(2)).emit('room', null);
      if (!room.members.some(m => !m.bot)) return drop(room);
      if (room.hostId === id) room.hostId = room.members.find(m => !m.bot).id;
      if (g) afterGameChange(room);
      push(room); pushLobby();
    },
    'god:setTotal': ({ roomId, seat, total }) => {
      const room = rooms.get(roomId) || fail('Нет стола');
      const p = gameOf(room).players[seat] || fail('Нет игрока');
      if (!Number.isInteger(total) || Math.abs(total) > 100000) fail('Неверное число');
      p.total = total;
      push(room);
    },
    'god:ban': ({ userId, banned }) => {
      const u = usersDb.byId(userId) || fail('Нет пользователя');
      if (isAdmin(u)) fail('Нельзя заблокировать администратора');
      usersDb.setBanned(userId, !!banned);
      if (banned) io.to('user:' + userId).disconnectSockets(true);
    },
  };

  // ---------- подключение ----------
  function attach(socket, user) {
    const reply = (cb, data) => typeof cb === 'function' && cb(data);
    // Ограничение частоты: не больше 40 событий за 5 секунд с одного соединения.
    let bucket = 40;
    const refill = setInterval(() => { bucket = Math.min(40, bucket + 8); }, 1000);
    socket.on('disconnect', () => clearInterval(refill));
    const wrap = fn => (payloadArg, cb) => {
      if (typeof payloadArg === 'function') { cb = payloadArg; payloadArg = {}; }
      if (--bucket < 0) return reply(cb, { ok: false, error: 'Слишком часто, подождите секунду' });
      try { reply(cb, { ok: true, ...(fn(payloadArg || {}) || {}) }); }
      catch (e) {
        const expected = e instanceof RoomError || e instanceof E.GameError;
        if (!expected) console.error(e);
        reply(cb, { ok: false, error: expected ? e.message : 'Ошибка сервера' });
      }
    };

    socket.join('user:' + user.id);
    socket.join('lobby');
    online.set(user.id, (online.get(user.id) || 0) + 1);
    socket.emit('lobby', lobby());
    const room = roomOfUser(user.id);
    if (room) push(room);

    for (const [name, fn] of Object.entries(actions)) socket.on(name, wrap(p => fn(user, p)));
    if (isAdmin(user)) {
      socket.join('god');
      for (const [name, fn] of Object.entries(god)) socket.on(name, wrap(fn));
    }

    socket.on('disconnect', () => {
      const n = (online.get(user.id) || 1) - 1;
      if (n > 0) online.set(user.id, n); else online.delete(user.id);
      const r = roomOfUser(user.id);
      if (r) push(r);
    });
  }

  // Восстановленные после перезапуска столы: запустить ботов.
  for (const r of rooms.values()) scheduleBot(r);

  // Уборка: столы без людей в сети и без идущей партии старше суток.
  setInterval(() => {
    const now = Date.now();
    for (const r of rooms.values()) {
      const nobody = !r.members.some(m => !m.bot && isOnline(m));
      if (nobody && now - r.created > 24 * 3600e3 && (!r.game || r.game.finished)) drop(r);
    }
  }, 3600e3).unref();

  return { attach };
}
