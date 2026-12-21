// Столы: лобби, рассадка, боты, игровые действия, панель God Eye.
import crypto from 'node:crypto';
import * as E from './engine.js';
import { botStep, BOT_LEVELS, DEFAULT_LEVEL } from './bot/index.js';
import { processEvents } from './achievements.js';
import { updateMedals } from './medals.js';
import { updateRecords, records, RECORDS } from './daily.js';
import { flairOf, forgetFlair } from './flair.js';
import * as F from './friends.js';
import { resetAvatar } from './avatars.js';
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
  const rooms = new Map(roomStore.all().map(r => { E.migrate(r.game); return [r.id, r]; }));
  const botTimers = new Map();
  const online = new Map(); // userId -> число сокетов

  const memberId = userId => `u:${userId}`;
  const userIdOf = (game, seat) => {
    const p = game.players[seat];
    return p && !p.bot && p.id.startsWith('u:') ? Number(p.id.slice(2)) : null;
  };
  const isMember = (room, userId) => room.members.some(m => m.id === memberId(userId));
  const humans = room => room.members.filter(m => !m.bot).map(m => Number(m.id.slice(2)));

  // За каким столом игрок сейчас (активный стол). Отложенных партий у игрока может быть сколько угодно.
  const active = new Map(); // userId -> roomId
  for (const r of rooms.values()) {
    if (!r.paused) for (const id of humans(r)) if (!active.has(id)) active.set(id, r.id);
  }
  const roomOfUser = userId => {
    const r = rooms.get(active.get(userId));
    return r && !r.paused && isMember(r, userId) ? r : undefined;
  };

  /** Мои партии: начатые и не законченные столы, за которыми я сейчас не сижу (в том числе отложенные). */
  function myGames(userId) {
    return [...rooms.values()]
      .filter(r => isMember(r, userId) && r.game && !r.game.finished && (r.paused || active.get(userId) !== r.id))
      .sort((a, b) => (b.updated || 0) - (a.updated || 0))
      .map(r => ({
        id: r.id, name: r.name, paused: !!r.paused, round: r.game.round, updated: r.updated || r.created,
        manager: r.hostId === memberId(userId),
        players: r.game.players.map(p => ({ name: p.name, total: p.total, bot: p.bot, out: p.out })),
      }));
  }
  const sendMyGames = userId => io.to('user:' + userId).emit('myGames', myGames(userId));
  /** Игрок больше не за этим столом (исключён или заменён ботом). */
  function leaveSeat(userId, room) {
    if (active.get(userId) === room.id) active.delete(userId);
    io.to('user:' + userId).emit('room', null, 'removed');
    sendMyGames(userId);
  }
  const isOnline = m => m.bot || online.has(Number(m.id.slice(2)));

  /** Кто управляет столом: создатель, а если он не в сети — первый человек в сети. */
  function managerId(room) {
    const host = room.members.find(m => m.id === room.hostId);
    if (host && isOnline(host)) return host.id;
    return room.members.find(m => !m.bot && isOnline(m))?.id ?? room.hostId;
  }

  // ---------- рассылка ----------
  const lobby = () => [...rooms.values()].filter(r => !r.paused).map(r => ({
    id: r.id, name: r.name, maxPlayers: r.maxPlayers,
    players: r.members.map(m => m.name),
    target: r.target || 1000, chaos: !!r.chaos,
    status: r.game ? (r.game.finished ? 'finished' : 'playing') : 'waiting',
  }));

  function payload(room, uidNum) {
    const me = memberId(uidNum);
    const seat = room.game ? room.game.players.findIndex(p => p.id === me) : -1;
    return {
      id: room.id, name: room.name, maxPlayers: room.maxPlayers, target: room.target || 1000, chaos: !!room.chaos,
      hostId: room.hostId, manager: managerId(room) === me, me,
      members: room.members.map(m => ({ id: m.id, name: m.name, bot: m.bot, level: m.level, online: isOnline(m) })),
      chat: room.chat.slice(-60),
      game: room.game ? E.view(room.game, seat) : null,
      flair: Object.fromEntries(room.members.filter(m => !m.bot).map(m => [m.id, flairOf(Number(m.id.slice(2)))])),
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

  function pause(room, why) {
    room.paused = true;
    clearTimeout(botTimers.get(room.id));
    for (const id of humans(room)) {
      if (active.get(id) === room.id) { active.delete(id); io.to('user:' + id).emit('room', null, 'paused'); }
    }
    room.chat.push({ name: '—', text: why, at: Date.now() });
    push(room); pushLobby();
  }

  function push(room) {
    room.updated = Date.now();
    if (room.members.some(m => !m.bot && isOnline(m))) room.seen = room.updated;
    for (const id of humans(room)) {
      // Стол получают только те, кто за ним сейчас сидит; остальным обновляется список «Мои партии».
      if (!room.paused && active.get(id) === room.id) io.to('user:' + id).emit('room', payload(room, id));
      else sendMyGames(id);
    }
    io.to('god').emit('god:room', godView(room));
    roomStore.save(room);
    scheduleBot(room);
  }

  function drop(room) {
    clearTimeout(botTimers.get(room.id));
    rooms.delete(room.id);
    roomStore.delete(room.id);
    for (const id of humans(room)) {
      if (active.get(id) === room.id) { active.delete(id); io.to('user:' + id).emit('room', null, 'deleted'); }
      sendMyGames(id);
    }
    io.to('god').emit('god:removed', room.id);
    pushLobby();
  }

  // ---------- друзья ----------
  /** Список друзей с тем, кто в сети и где сидит. */
  function friendsView(userId) {
    const list = F.friendsOf(userId).map(f => {
      const r = f.status === 'friend' ? roomOfUser(f.id) : undefined;
      return {
        ...f, online: online.has(f.id), flair: flairOf(f.id),
        where: r ? { id: r.id, name: r.name, playing: !!r.game && !r.game.finished, open: !r.game && r.members.length < r.maxPlayers } : null,
      };
    });
    return { friends: list, recent: F.recentOpponents(userId).map(o => ({ ...o, flair: flairOf(o.id) })) };
  }
  const sendFriends = userId => { if (online.has(userId)) io.to('user:' + userId).emit('friends', friendsView(userId)); };
  /** Друзьям в сети: у меня поменялся статус (вошёл, вышел, сел за стол). */
  const tellFriends = userId => { for (const id of F.friendIds(userId)) sendFriends(id); };
  const friendCall = fn => { try { return fn(); } catch (e) { if (e instanceof F.FriendError) fail(e.message); throw e; } };

  // ---------- после каждого игрового изменения ----------
  function afterGameChange(room) {
    const g = room.game;
    if (!g) return;
    // Пока ход можно отменить, события (достижения, статистика) ждут — за отменённое ничего не засчитывается.
    if (E.canUndo(g)) return;
    const events = E.drainEvents(g);
    const unlocked = processEvents(g, events, seat => userIdOf(g, seat));
    for (const u of unlocked) { forgetFlair(u.userId); io.to('user:' + u.userId).emit('unlocked', u.achievement); }
    // Рекорды дня: новый владелец получает уведомление, прежний — что рекорд побили; лобби обновляет панель.
    const rec = updateRecords(g, events, seat => userIdOf(g, seat));
    for (const u of rec.unlocked) { forgetFlair(u.userId); io.to('user:' + u.userId).emit('unlocked', u.achievement); }
    for (const b of rec.beaten) {
      const r = RECORDS.find(x => x.kind === b.kind);
      io.to('user:' + b.userId).emit('notice', { text: `Рекорд дня! ${r.name}: ${b.value} ${r.unit}.` });
      if (b.prevUser && b.prevUser !== b.userId) io.to('user:' + b.prevUser).emit('notice', { text: `${rec.login(b.userId)} побил ваш рекорд дня «${r.name}»: ${b.value} ${r.unit}.` });
    }
    if (rec.beaten.length) io.to('lobby').emit('records', records());
    // Живые медали: пересчёт после раунда, когда меняются счётчики.
    if (events.some(e => e.type === 'roundEnd' || e.type === 'gameEnd')) {
      for (const n of updateMedals()) { forgetFlair(n.userId); io.to('user:' + n.userId).emit('notice', n); }
    }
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
    if (room.paused || !g || g.finished || !st || st.roundOver || !g.players[st.turn].bot) return;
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
    createRoom(user, { name, maxPlayers, target, chaos } = {}) {
      if (roomOfUser(user.id)) fail('Вы уже за столом');
      const room = {
        id: uid(), name: cleanText(name, 24) || `Стол ${user.login}`,
        hostId: memberId(user.id), maxPlayers: Math.min(8, Math.max(2, Number(maxPlayers) || 4)),
        members: [{ id: memberId(user.id), name: user.login, bot: false }],
        game: null, chat: [], created: Date.now(), recorded: false,
        target: E.TARGETS.includes(Number(target)) ? Number(target) : 1000, chaos: !!chaos,
      };
      rooms.set(room.id, room);
      active.set(user.id, room.id);
      push(room); pushLobby();
      return { roomId: room.id };
    },

    joinRoom(user, { roomId } = {}) {
      const room = rooms.get(roomId) || fail('Стол не найден');
      const cur = roomOfUser(user.id);
      if (cur && cur !== room) fail('Сначала выйдите из-за текущего стола или отложите партию');
      if (room.paused) fail('Партия отложена — её можно продолжить из «Моих партий»');
      if (!isMember(room, user.id)) {
        if (room.game && !room.game.finished) fail('Игра уже идёт');
        if (room.members.length >= room.maxPlayers) fail('Стол заполнен');
        room.members.push({ id: memberId(user.id), name: user.login, bot: false });
      }
      active.set(user.id, room.id);
      push(room); pushLobby();
    },

    leaveRoom(user) {
      const room = mine(user);
      if (room.game && !room.game.finished) fail('Идёт партия — её можно отложить и продолжить позже');
      room.members = room.members.filter(m => m.id !== memberId(user.id));
      active.delete(user.id);
      io.to('user:' + user.id).emit('room', null, 'left');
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
      if (!m.bot) leaveSeat(Number(m.id.slice(2)), room);
      push(room); pushLobby();
    },

    startGame(user) {
      const room = managed(user);
      if (room.game && !room.game.finished) fail('Игра уже идёт');
      if (room.members.length < 2) fail('Нужно минимум 2 игрока');
      room.game = E.newGame(room.members, { target: room.target || 1000, chaos: !!room.chaos });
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
      leaveSeat(Number(humanId.slice(2)), room);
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
    undo: (user) => play(user, (g, id) => E.undo(g, id)),

    /** Отложить партию: все возвращаются в лобби, стол сохраняется целиком до продолжения. */
    pauseGame(user) {
      const room = managed(user);
      const g = gameOf(room);
      if (g.finished) fail('Партия уже окончена');
      pause(room, `${user.login} откладывает партию`);
    },

    /** Продолжить свою партию (отложенную или идущую без меня). Остальные свободные участники садятся тоже. */
    resumeGame(user, { roomId } = {}) {
      const room = rooms.get(roomId) || fail('Партия не найдена');
      if (!isMember(room, user.id)) fail('Вы не участник этой партии');
      const cur = roomOfUser(user.id);
      if (cur && cur !== room) fail('Сначала отложите или закончите текущую партию');
      if (room.paused) {
        room.paused = false;
        room.chat.push({ name: '—', text: `${user.login} продолжает партию`, at: Date.now() });
        for (const id of humans(room)) if (id !== user.id && !roomOfUser(id)) active.set(id, room.id);
      }
      active.set(user.id, room.id);
      push(room); pushLobby();
    },

    deleteGame(user, { roomId } = {}) {
      const room = rooms.get(roomId) || fail('Партия не найдена');
      if (room.hostId !== memberId(user.id)) fail('Удалить партию может только её создатель');
      if (!room.paused) fail('Сначала отложите партию');
      drop(room);
    },

    friends(user) { return friendsView(user.id); },

    friendAdd(user, { login, id } = {}) {
      const r = friendCall(() => F.request(user.id, id != null ? Number(id) : login));
      sendFriends(user.id); sendFriends(r.other.id);
      if (r.status === 'outgoing') io.to('user:' + r.other.id).emit('friendRequest', { id: user.id, login: user.login });
      return { status: r.status, login: r.other.login };
    },

    friendAccept(user, { id } = {}) {
      friendCall(() => F.accept(user.id, Number(id)));
      sendFriends(user.id); sendFriends(Number(id));
    },

    friendRemove(user, { id } = {}) {
      friendCall(() => F.remove(user.id, Number(id)));
      sendFriends(user.id); sendFriends(Number(id));
    },

    /** Позвать друга за свой стол (стол ещё не начат и есть место). */
    inviteFriend(user, { id } = {}) {
      const friendId = Number(id);
      if (!F.areFriends(user.id, friendId)) fail('Позвать можно только друга');
      const room = mine(user);
      if (room.game) fail('Игра уже идёт: позвать можно до начала');
      if (room.members.length >= room.maxPlayers) fail('Стол заполнен');
      if (isMember(room, friendId)) fail('Друг уже за столом');
      if (!online.has(friendId)) fail('Друг не в сети: отправьте ему ссылку на стол');
      io.to('user:' + friendId).emit('invite', { from: user.login, roomId: room.id, roomName: room.name });
    },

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
    'god:resetAvatar': ({ userId }) => { resetAvatar(Number(userId)); forgetFlair(Number(userId)); },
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
      if (id.startsWith('u:')) leaveSeat(Number(id.slice(2)), room);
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
    if (online.get(user.id) === 1) tellFriends(user.id);
    socket.emit('lobby', lobby());
    socket.emit('myGames', myGames(user.id));
    const room = roomOfUser(user.id);
    // При переподключении клиент должен узнать, что его уже нет за прежним столом (например, заменили ботом).
    // Ошибка в одном столе не должна ронять весь сервер.
    try { if (room) push(room); else socket.emit('room', null); }
    catch (e) { console.error('[стол]', room?.id, e); socket.emit('room', null); }

    for (const [name, fn] of Object.entries(actions)) socket.on(name, wrap(p => fn(user, p)));
    if (isAdmin(user)) {
      socket.join('god');
      for (const [name, fn] of Object.entries(god)) socket.on(name, wrap(fn));
    }

    socket.on('disconnect', () => {
      const n = (online.get(user.id) || 1) - 1;
      if (n > 0) online.set(user.id, n); else { online.delete(user.id); tellFriends(user.id); }
      const r = roomOfUser(user.id);
      if (r) push(r);
    });
  }

  // Восстановленные после перезапуска столы: запустить ботов.
  for (const r of rooms.values()) scheduleBot(r);

  // Брошенная партия (10 минут никого из людей в сети) сама откладывается и уходит в «Мои партии».
  setInterval(() => {
    const now = Date.now();
    for (const r of rooms.values()) {
      const nobody = !r.members.some(m => !m.bot && isOnline(m));
      if (!r.paused && nobody && r.game && !r.game.finished && now - (r.seen || r.updated || r.created) > 10 * 60e3) {
        pause(r, 'Все вышли — партия отложена автоматически');
      }
    }
  }, 60e3).unref();

  // Уборка: столы без людей в сети и без идущей партии старше суток.
  setInterval(() => {
    const now = Date.now();
    for (const r of rooms.values()) {
      const nobody = !r.members.some(m => !m.bot && isOnline(m));
      if (nobody && now - r.created > 24 * 3600e3 && (!r.game || r.game.finished)) drop(r);
      // Отложенные партии живут полгода с последнего хода.
      else if (r.paused && now - (r.updated || r.created) > 180 * 86400e3) drop(r);
    }
  }, 3600e3).unref();

  return { attach };
}
