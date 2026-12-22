// Столы: лобби, рассадка, боты, игровые действия, панель God Eye.
import crypto from 'node:crypto';
import * as E from './engine.js';
import { botStep, BOT_LEVELS, DEFAULT_LEVEL, coachCheck } from './bot/index.js';
import { processEvents, ACHIEVEMENTS } from './achievements.js';
const ACH_BY_ID = new Map(ACHIEVEMENTS.map(a => [a.id, a]));
import { updateMedals } from './medals.js';
import { updateRecords, records, RECORDS } from './daily.js';
import { PERSONAS, personaById, personaFor, lineFor, shadowStyle } from './bot/personas.js';
import { CAMPAIGN, soloOf, soloResult, dealSeed, seededRnd, dailyPlayed, dailyStart, dailyRecord, weeklyOf } from './solo.js';
import { moscow } from './achievements.js';
import { frame, saveGame } from './history.js';
import * as C from './compete.js';
import * as W from './watch.js';
import * as K from './collect.js';
import { unlocks } from './db.js';
import { notifyTg, canNotify, roomLink, siteUrl } from './notify.js';
import { flairOf, forgetFlair } from './flair.js';
import * as F from './friends.js';
import { resetAvatar } from './avatars.js';
import { roomStore, history, users as usersDb, stats as statsDb } from './db.js';
const statsOf = id => statsDb.get(id);
import { isAdmin, resetPassword } from './auth.js';
import { recordMove, noteGame } from './bot/learn.js';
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
  const lobby = () => [...rooms.values()].filter(r => !r.paused && !r.mode).map(r => ({
    id: r.id, name: r.name, maxPlayers: r.maxPlayers,
    players: r.members.map(m => m.name),
    target: r.target || 1000, chaos: !!r.chaos, house: (r.house || []).length, watchers: io.sockets.adapter.rooms.get('watch:' + r.id)?.size || 0,
    status: r.game ? (r.game.finished ? 'finished' : 'playing') : 'waiting',
  }));

  function payload(room, uidNum) {
    const me = memberId(uidNum);
    const seat = room.game ? room.game.players.findIndex(p => p.id === me) : -1;
    return {
      id: room.id, name: room.name, maxPlayers: room.maxPlayers, target: room.target || 1000, chaos: !!room.chaos, house: room.house || [], teams: !!room.teams,
      marathon: room.marathon ? { games: room.marathon.games, done: room.marathon.done, totals: room.marathon.totals } : null,
      hostId: room.hostId, manager: managerId(room) === me, me, style: room.style || null, oneRound: room.mode?.kind === 'daily', cut: room.cut ? { seat: room.cut.seat, until: room.cut.until, size: E.makeDeck().length } : null, lastCut: room.game?.lastCut || null,
      hostName: room.members.find(m => m.id === room.hostId)?.name || null,
      members: room.members.map(m => ({ id: m.id, name: m.name, bot: m.bot, level: m.level, persona: m.persona, online: isOnline(m) })),
      chat: room.chat.slice(-60),
      game: room.game ? E.view(room.game, seat) : null,
      flair: Object.fromEntries(room.members.filter(m => !m.bot).map(m => [m.id, flairOf(Number(m.id.slice(2)))])),
    };
  }

  /** Что видит зритель: стол без рук (кроме конца раунда), шансы, ставки. */
  const watchPayload = room => ({
    id: room.id, name: room.name, maxPlayers: room.maxPlayers, hostId: room.hostId, manager: false, me: null, watching: true,
    members: room.members.map(m => ({ id: m.id, name: m.name, bot: m.bot, level: m.level, persona: m.persona, online: isOnline(m) })),
    chat: room.chat.slice(-60),
    game: E.view(room.game, -1),
    flair: Object.fromEntries(room.members.filter(m => !m.bot).map(m => [m.id, flairOf(Number(m.id.slice(2)))])),
    chances: W.chances(room.game),
    bets: (room.bets || []).map(b => ({ login: b.login, name: b.name, stake: b.stake, odds: b.odds })),
  });

  const godView = room => ({
    id: room.id, name: room.name, created: room.created, hostId: room.hostId,
    members: room.members.map(m => ({ id: m.id, name: m.name, bot: m.bot, level: m.level, persona: m.persona, online: isOnline(m) })),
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
    // Для «Ока бога» и зрителей собираем данные, только если кто-то смотрит.
    if (listeners('god')) io.to('god').emit('god:room', godView(room));
    if (room.game && listeners('watch:' + room.id)) io.to('watch:' + room.id).emit('watch', watchPayload(room));
    dirty.add(room);
    scheduleBot(room);
  }

  const listeners = name => io.sockets.adapter.rooms.get(name)?.size > 0;
  // Стол сохраняется в базу не на каждом ходу, а раз в 1,5 секунды (и при остановке сервера) — это заметно дешевле.
  const dirty = new Set();
  const flushRooms = () => {
    for (const room of dirty) if (rooms.get(room.id) === room) { try { roomStore.save(room); } catch (e) { console.error('[save]', e.message); } }
    dirty.clear();
  };
  setInterval(flushRooms, 1500).unref();
  for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => { flushRooms(); process.exit(0); });
  process.once('beforeExit', flushRooms);

  function drop(room) {
    clearTimeout(botTimers.get(room.id));
    if (!room.game?.finished) {
      W.refundBets(room);
      for (const [uidS, stake] of Object.entries(room.selfBets || {})) W.addChips(Number(uidS), stake);
    }
    rooms.delete(room.id);
    dirty.delete(room);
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

  /** Очевидцы: остальные люди за столом получают достижение, когда соперник делает кантраме или открывает легендарное. */
  function witnesses(g, events, unlocked) {
    const out = [];
    const humans = g.players.map((_, i) => userIdOf(g, i));
    const others = seat => humans.filter((u, i) => u && i !== seat);
    const give = (userId, id) => { if (unlocks.add(userId, 'ach:' + id)) out.push({ userId, achievement: ACH_BY_ID.get(id) }); };
    for (const ev of events) {
      if (ev.type !== 'roundEnd' || !ev.kantrame || ev.winner == null) continue;
      for (const u of others(ev.winner)) {
        give(u, 'witness_kantrame');
        if ((g.track?.[ev.winner]?.kantrame || 0) >= 2) give(u, 'witness_double');
      }
    }
    for (const x of unlocked) {
      if (x.achievement?.rarity !== 'legendary') continue;
      const seat = humans.indexOf(x.userId);
      if (seat >= 0) for (const u of others(seat)) give(u, 'witness_legend');
    }
    return out;
  }

  /**
   * Бот-тренер: на каждом сбросе человека сравниваем его выбор с оценкой Гроссмейстера.
   * После раунда — до трёх сбросов, которые можно было сыграть заметно лучше. Можно выключить в «Оформлении».
   */
  function coachNote(g, memberIdStr, cardId, user) {
    try {
      if (usersDb.settings(usersDb.byId(user.id) || {}).coach === false) return;
      const seat = g.players.findIndex(p => p.id === memberIdStr);
      if (seat < 0 || g.state?.phase !== 'play') return;
      const r = coachCheck(g, seat, cardId);
      if (!r) return;
      const { mine, best } = r;
      if (best.card.id === cardId) return;
      const loss = best.s - mine.s;
      if (loss < 4) return; // мелкие расхождения — дело вкуса
      g.coach ||= {};
      (g.coach[seat] ||= []).push({ round: g.round, chosen: mine.card, best: best.card, loss: Math.round(loss) });
    } catch { /* тренер не должен мешать игре */ }
  }

  /** «Ваш ход» в Telegram, если человек не в сети, а за столом его ждут другие люди. */
  function nudgeTurn(room) {
    const g = room.game;
    if (!g || g.finished || room.paused || !g.state || g.state.roundOver) return;
    const p = g.players[g.state.turn];
    if (!p || p.bot) return;
    const uid = Number(p.id.slice(2));
    const humans = g.players.filter(x => !x.bot).length;
    if (humans < 2 || online.has(uid)) return;
    notifyTg(uid, 'turn:' + room.id, `Ваш ход в «${room.name}» — за столом ждут. ${roomLink(room.id)}`, 15);
  }

  // ---------- после каждого игрового изменения ----------
  function afterGameChange(room) {
    const g = room.game;
    if (!g) return;
    // Пока ход можно отменить, события (достижения, статистика) ждут — за отменённое ничего не засчитывается.
    if (E.canUndo(g)) return;
    nudgeTurn(room);
    // Расклад дня: после первого (и единственного) раунда — результат в таблицу дня.
    if (room.mode?.kind === 'daily' && g.state?.roundOver && !room.dailyDone) {
      room.dailyDone = true;
      const human = room.members.find(m => !m.bot);
      const uidN = human && Number(human.id.slice(2));
      const seat = g.players.findIndex(p => p.id === human?.id);
      if (uidN && seat >= 0) {
        const r = dailyRecord(uidN, room.mode.day, g.players[seat].total);
        io.to('user:' + uidN).emit('notice', { text: `Расклад дня: ${r.score} очков — ${r.place}-е место из ${r.total}.` });
      }
    }
    const events = E.drainEvents(g);
    const unlocked = processEvents(g, events, seat => userIdOf(g, seat));
    unlocked.push(...witnesses(g, events, unlocked));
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
    // Бот-тренер: после раунда — до трёх самых заметных промахов в сбросе.
    if (g.coach && events.some(e => e.type === 'roundEnd' || e.type === 'gameEnd')) {
      for (const [seatS, list] of Object.entries(g.coach)) {
        const p = g.players[Number(seatS)];
        const top = list.filter(x => x.round === g.round).sort((a, b) => b.loss - a.loss).slice(0, 3);
        if (p && !p.bot && top.length) io.to('user:' + Number(p.id.slice(2))).emit('coach', { round: g.round, tips: top });
      }
      g.coach = {};
    }
    // Комментарии зрителей — игрокам в чат после раунда.
    if (room.comments?.length && events.some(e => e.type === 'roundEnd' || e.type === 'gameEnd')) {
      for (const c of room.comments) room.chat.push({ name: `👁 ${c.name}`, text: c.text, at: Date.now() });
      room.chat = room.chat.slice(-100);
      room.comments = [];
    }
    if (events.some(e => e.type === 'roundEnd' || e.type === 'gameEnd')) {
      for (const n of updateMedals()) { forgetFlair(n.userId); io.to('user:' + n.userId).emit('notice', n); }
    }
    chatter(room, events);
    // Золотая карта взята из колоды — в альбом человеку (повтор ничего не добавляет).
    for (const ev of events) {
      if (ev.type !== 'goldDraw') continue;
      const u = userIdOf(g, ev.seat);
      if (!u) continue;
      const r = K.albumTake(u, ev.card);
      const NM = { 1: 'туз', 11: 'валет', 12: 'дама', 13: 'король' };
      const nm = ev.card.joker ? `${ev.card.color === 'red' ? 'красный' : 'чёрный'} джокер` : `${NM[ev.card.rank] || ev.card.rank} ${{ S: '♠', H: '♥', D: '♦', C: '♣' }[ev.card.suit]}`;
      io.to('user:' + u).emit('notice', { text: r.isNew ? `Золотая карта! В альбом: ${nm}.` : `Золотая карта: ${nm} — такая в альбоме уже есть.` });
      for (const a of r.unlocked) io.to('user:' + u).emit('unlocked', a);
      forgetFlair(u);
    }
    // Реплей: кадр в начале каждого хода и в конце раунда.
    if (g.state) {
      const key = `${g.round}:${g.state.turn}:${g.state.roundOver}`;
      if (room.replayKey !== key) {
        room.replayKey = key;
        (room.replay ||= []).push(frame(g));
      }
    }
    if (g.finished && !room.recorded) {
      room.recorded = true;
      room.lastReplay = saveGame(room, seat => userIdOf(g, seat));
      for (let i = 0; i < g.players.length; i++) { const u = userIdOf(g, i) && usersDb.byId(userIdOf(g, i)); if (u && isAdmin(u)) noteGame(u.id); }
      // Эло, лиги, сезон, кубок.
      const tell = (userId, text) => io.to('user:' + userId).emit('notice', { text });
      const live = g.players.map((p, i) => ({ userId: userIdOf(g, i), level: p.level, total: p.total, out: p.out })).filter(p => !p.out);
      if (live.some(p => p.userId)) {
        for (const r of C.rateGame(live)) {
          const d = r.after - r.before;
          tell(r.userId, `Рейтинг: ${r.after} (${d >= 0 ? '+' : ''}${d})${r.promoted ? ` — новая лига: ${r.promoted.name}!` : ''}`);
          if (r.league.id === 'diamond' && unlocks.add(r.userId, 'ach:league_diamond')) io.to('user:' + r.userId).emit('unlocked', { id: 'league_diamond', name: 'Алмазная лига', desc: 'Подняться в алмазную лигу (Эло 1700+)' });
          forgetFlair(r.userId);
        }
      }
      g.players.forEach((p, i) => {
        const u = userIdOf(g, i);
        if (!u) return;
        const s = C.seasonGame(u, g.winners.includes(i), g.track?.[i]?.kantrame || 0);
        for (const a of s.unlocked) io.to('user:' + u).emit('unlocked', a.achievement);
      });
      for (const b of W.settleBets(room)) io.to('user:' + b.userId).emit('notice', { text: b.text });
      // Ставки на себя: победа — ставка × число игроков × 0,9; проигрыш — ставка сгорает.
      for (const [uidS, stake] of Object.entries(room.selfBets || {})) {
        const uidN = Number(uidS), seat = g.players.findIndex(p => p.id === memberId(uidN));
        const won = seat >= 0 && g.winners.includes(seat);
        const pay = won ? Math.round(stake * g.players.length * 0.9) : 0;
        if (pay) W.addChips(uidN, pay);
        io.to('user:' + uidN).emit('notice', { text: won ? `Ставка на себя сыграла: +${pay} фишек!` : `Ставка на себя (${stake} фишек) не сыграла — в другой раз!` });
      }
      room.selfBets = {};
      // Марафон: серия партий за одним столом, общий зачёт по сумме очков.
      if (room.marathon && !room.marathon.counted?.includes(g.startedAt)) {
        const mr = room.marathon;
        mr.counted = [...(mr.counted || []), g.startedAt];
        mr.done++;
        for (const p of g.players) mr.totals[p.name] = (mr.totals[p.name] || 0) + p.total;
        const table = Object.entries(mr.totals).sort((a, b) => b[1] - a[1]);
        const line = table.map(([n, t], i) => `${['🥇', '🥈', '🥉'][i] || `${i + 1}.`} ${n} — ${t}`).join(', ');
        const over = mr.done >= mr.games;
        room.chat.push({ name: '🏁 Марафон', text: over ? `Финиш! ${line}` : `После ${mr.done} из ${mr.games}: ${line}`, at: Date.now() });
        if (over) for (const uidN of humans(room)) io.to('user:' + uidN).emit('notice', { text: `Марафон окончен! Победитель — ${table[0][0]} (${table[0][1]} очков).` });
      }
      // Коллекции: золотые карты, путешествие, талисман, праздник.
      g.players.forEach((p, i) => {
        const u = userIdOf(g, i);
        const userRow = u && usersDb.byId(u);
        if (!userRow) return;
        const won = g.winners.includes(i);
        const travel = K.travelCheck(u);
        const mascot = K.mascotGain(userRow, 10 + (won ? 10 : 0) + 2 * (g.track?.[i]?.roundWins || 0));
        // Коллекция фигур: одна фигура колоды, которой человек играл (у гостя — колода хозяина, если не включил свою).
        const sets = usersDb.settings(userRow);
        const deckId = (room.style && room.hostId !== memberId(u) && !sets.ownStyle ? room.style.deck : sets.deck) || 'mine';
        const fig = K.figureDrop(u, deckId);
        const FN = { 11: 'Валет', 12: 'Дама', 13: 'Король' }, SU = { S: '♠', H: '♥', D: '♦', C: '♣' };
        tell(u, fig.isNew ? `Новая фигура в коллекцию: ${FN[fig.card.slice(1)]} ${SU[fig.card[0]]} (${fig.count} из 12 в этой колоде).` : `Фигура ${FN[fig.card.slice(1)]} ${SU[fig.card[0]]} — такая уже есть.`);
        for (const t of [...travel.notes, ...mascot.notes]) tell(u, t);
        for (const a of [...travel.unlocked, ...mascot.unlocked, ...K.eventCheck(u)]) io.to('user:' + u).emit('unlocked', a);
        forgetFlair(u);
      });
      if (room.mode?.kind === 'cup') {
        const w = g.winners.length === 1 ? userIdOf(g, g.winners[0]) : null;
        if (w) {
          const r = C.cupResult(room.mode, w);
          for (const n of r.notes) tell(n.userId, n.text);
          for (const a of r.unlocked) io.to('user:' + a.userId).emit('unlocked', a.achievement);
        }
      }
      room.replay = [];
      // Одиночная игра (кампания, лестница): прогресс и уведомление.
      if (room.mode) {
        const human = room.members.find(m => !m.bot);
        const uidNum = human && Number(human.id.slice(2));
        const seat = g.players.findIndex(p => p.id === human?.id);
        if (uidNum && seat >= 0) {
          const r = soloResult(uidNum, room.mode, g.winners.includes(seat));
          if (r.text) io.to('user:' + uidNum).emit('notice', { text: r.text });
          if (room.mode.kind === 'weekly') {
            const w = room.mode;
            const first = g.winners.includes(seat) && unlocks.add(uidNum, 'weekly:' + w.key);
            if (first) W.addChips(uidNum, w.prize);
            io.to('user:' + uidNum).emit('notice', { text: g.winners.includes(seat) ? (first ? `Испытание недели «${w.title}» пройдено! +${w.prize} фишек.` : `Испытание «${w.title}» снова пройдено (награда — раз в неделю).`) : `Испытание «${w.title}» не далось. Попробуйте ещё раз!` });
          }
          for (const a of r.unlocked) { forgetFlair(uidNum); io.to('user:' + uidNum).emit('unlocked', a); }
        }
      }
      history.add(room.name, g.round, {
        players: g.players.map(p => ({ name: p.name, total: p.total, bot: p.bot, out: p.out })),
        winners: g.winners.map(i => g.players[i].name),
        rounds: g.rounds,
      });
      pushLobby();
    }
  }

  // ---------- подснять колоду перед сдачей ----------
  const CUT_WAIT = 30e3;
  /** Кто подснимает: живой игрок справа от следующего сдающего (это сдававший прошлый раунд); бот — ближайший живой. */
  function cutterSeat(g) {
    const n = g.players.length;
    for (let k = 0; k < n; k++) {
      const i = ((g.dealer - k) % n + n) % n;
      const p = g.players[i];
      if (p && !p.bot && !p.out) return i;
    }
    return -1;
  }
  function doCut(room, n) {
    const g = room.game;
    const cut = room.cut;
    if (!g || !cut) return;
    const size = E.makeDeck().length;
    const v = Math.floor(Number(n));
    const count = v >= 1 && v <= size - 1 ? v : 1 + Math.floor(Math.random() * (size - 1));
    room.cut = null;
    E.startRound(g, null, { cut: count, cutBy: cut.seat });
    afterGameChange(room);
    push(room);
  }
  // Кто не крутит колесо 30 секунд (или сервер перезапускался) — подснимаем случайно.
  setInterval(() => {
    for (const room of rooms.values()) if (room.cut && !room.paused && Date.now() > room.cut.until) { try { doCut(room); } catch (e) { console.error('[cut]', e.message); room.cut = null; } }
  }, 2000).unref();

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

  /** Бот уровня level: персонаж этого уровня (если свободен) или «Бот Имя». */
  function newBot(room, level, personaId) {
    const taken = new Set([...room.members.map(m => m.name), ...(room.game?.players.map(p => p.name) || [])]);
    const persona = personaId ? personaById(personaId) : personaFor(level, taken);
    return { id: 'bot:' + uid(), name: persona && !taken.has(persona.name) ? persona.name : botName(room), bot: true, level: persona?.level ?? level, persona: persona?.id };
  }

  // ---------- болтливые боты ----------
  /** Реплика бота в чат стола; не чаще раза в 6 секунд на стол (кроме конца партии). */
  function botSay(room, seat, event, force = false) {
    const g = room.game;
    const p = g?.players[seat];
    if (!p?.bot || room.quiet) return;
    if (!force && (Date.now() - (room.lastChatter || 0) < 6000 || Math.random() > 0.4)) return;
    const member = room.members.find(m => m.id === p.id);
    const text = lineFor(personaById(member?.persona), event);
    if (!text) return;
    room.lastChatter = Date.now();
    room.chat.push({ name: p.name, text, at: Date.now(), bot: true });
    room.chat = room.chat.slice(-100);
  }
  function chatter(room, events) {
    const g = room.game;
    const bots = g.players.map((p, i) => i).filter(i => g.players[i].bot && !g.players[i].out);
    if (!bots.length) return;
    for (const ev of events) {
      if (ev.type === 'open') botSay(room, ev.seat, 'open');
      else if (ev.type === 'bridge' && ev.count >= 6) botSay(room, ev.seat, 'bigBridge');
      else if (ev.type === 'swap') botSay(room, ev.seat, 'swap');
      else if (ev.type === 'roundEnd' && ev.winner != null) {
        if (g.players[ev.winner].bot) botSay(room, ev.winner, ev.kantrame ? 'kantrame' : 'close', ev.kantrame);
        else if (ev.kantrame) botSay(room, bots[Math.floor(Math.random() * bots.length)], 'rivalKantrame', true);
      } else if (ev.type === 'gameEnd') {
        const b = bots[Math.floor(Math.random() * bots.length)];
        botSay(room, b, ev.winners.includes(b) ? 'win' : 'lose', true);
      }
    }
  }

  const compete = fn => { try { return fn(); } catch (e) { if (e instanceof C.CompeteError) fail(e.message); throw e; } };

  function startSolo(user, mode, name, bots, target, chaos, { rnd, house } = {}) {
    if (roomOfUser(user.id)) fail('Сначала выйдите из-за текущего стола или отложите партию');
    const room = {
      id: uid(), name, hostId: memberId(user.id), maxPlayers: bots.length + 1,
      members: [{ id: memberId(user.id), name: user.login, bot: false }],
      game: null, chat: [], created: Date.now(), recorded: false, target, chaos: !!chaos, mode,
    };
    for (const b of bots) room.members.push(b.name ? { ...newBot(room, b.level), name: b.name, persona: null, styleW: b.styleW } : newBot(room, b.level ?? personaById(b.persona).level, b.persona));
    rooms.set(room.id, room);
    active.set(user.id, room.id);
    room.game = E.newGame(room.members, { target, chaos, house, ...(rnd ? { rnd } : {}) });
    room.game.startedAt = Date.now();
    room.replay = [];
    E.startRound(room.game, rnd);
    const greeter = room.game.players.findIndex(p => p.bot);
    botSay(room, greeter, 'greet', true);
    afterGameChange(room);
    push(room);
    return { roomId: room.id };
  }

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

  /** Оформление стола хозяина: гости видят его колоду, рубашку и сукно, пока не включат своё. */
  const styleOf = userId => { const s = usersDb.settings(usersDb.byId(userId) || {}); return { deck: s.deck, back: s.back, table: s.table }; };

  // ---------- действия игроков ----------
  const actions = {
    createRoom(user, { name, maxPlayers, target, chaos, house, teams, marathon } = {}) {
      if (roomOfUser(user.id)) fail('Вы уже за столом');
      const room = {
        id: uid(), name: cleanText(name, 24) || `Стол ${user.login}`,
        hostId: memberId(user.id), maxPlayers: Math.min(8, Math.max(2, Number(maxPlayers) || 4)),
        members: [{ id: memberId(user.id), name: user.login, bot: false }],
        game: null, chat: [], created: Date.now(), recorded: false,
        target: E.TARGETS.includes(Number(target)) ? Number(target) : 1000, chaos: !!chaos, style: styleOf(user.id), house: E.cleanHouse(house),
        teams: !!teams, marathon: [3, 5].includes(Number(marathon)) ? { games: Number(marathon), done: 0, totals: {} } : null,
      };
      rooms.set(room.id, room);
      active.set(user.id, room.id);
      push(room); pushLobby();
      return { roomId: room.id };
    },

    joinRoom(user, { roomId } = {}) {
      const room = rooms.get(roomId) || fail('Стол не найден');
      if (room.mode?.kind === 'cup' && !isMember(room, user.id) && C.myMatch(user.id, room.mode.cupId)?.index !== room.mode.index) fail('Это матч кубка для двух участников');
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
      room.members.push(newBot(room, botLevel(level)));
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

    solo(user) { return soloOf(user.id); },

    // ---------- кубок ----------
    cups(user) { return { cups: compete(() => C.cupsFor(user.id)) }; },
    cupCreate(user, p = {}) { return { cup: compete(() => C.createCup(user.id, p)) }; },
    cupJoin(user, { id } = {}) { return { cup: compete(() => C.joinCup(user.id, Number(id))) }; },
    cupLeave(user, { id } = {}) { return { cup: compete(() => C.leaveCup(user.id, Number(id))) }; },
    /** Матч кубка: если соперник уже создал стол — сесть к нему, иначе создать стол на двоих и позвать его. */
    cupPlay(user, { id } = {}) {
      const m = compete(() => C.myMatch(user.id, Number(id)));
      if (roomOfUser(user.id)) fail('Сначала выйдите из-за текущего стола');
      const same = [...rooms.values()].find(r => r.mode?.kind === 'cup' && r.mode.cupId === m.cupId && r.mode.round === m.round && r.mode.index === m.index && !r.game);
      if (same) return actions.joinRoom(user, { roomId: same.id }) || { roomId: same.id };
      const room = {
        id: uid(), name: m.name, hostId: memberId(user.id), maxPlayers: 2,
        members: [{ id: memberId(user.id), name: user.login, bot: false }],
        game: null, chat: [], created: Date.now(), recorded: false, target: 500, chaos: false,
        mode: { kind: 'cup', cupId: m.cupId, round: m.round, index: m.index }, style: styleOf(user.id),
      };
      rooms.set(room.id, room);
      active.set(user.id, room.id);
      if (online.has(m.opponent)) io.to('user:' + m.opponent).emit('invite', { from: user.login, roomId: room.id, roomName: room.name });
      push(room);
      return { roomId: room.id };
    },

    /** Кампания «Путь к Тысяче»: стол с персонажами этапа и сразу партия. */
    playCampaign(user, { stage } = {}) {
      const n = Number(stage);
      const s = soloOf(user.id);
      const st = CAMPAIGN[n - 1] || fail('Нет такого этапа');
      if (n > s.stage) fail('Этот этап ещё закрыт: сначала пройдите предыдущий');
      return startSolo(user, { kind: 'campaign', stage: n }, `Путь к Тысяче · ${st.title}`, st.bots.map(id => ({ persona: id })), st.target, st.chaos);
    },

    /** Лестница ботов: дуэль до 500 с ботом текущей ступени. */
    playLadder(user) {
      const s = soloOf(user.id);
      return startSolo(user, { kind: 'ladder', level: s.ladder }, `Лестница · ступень ${s.ladder}`, [{ level: s.ladder }], 500, false);
    },

    /** Расклад дня: одна и та же сдача у всех игроков дня, один раунд против Мастера. Одна попытка в день. */
    playDaily(user) {
      const { day } = moscow();
      const was = dailyPlayed(user.id, day);
      if (was === 'playing') fail('Расклад дня уже начат — продолжите его из «Моих партий»');
      if (was != null) fail('Сегодняшний расклад вы уже сыграли — новый будет завтра');
      if (roomOfUser(user.id)) fail('Сначала выйдите из-за текущего стола или отложите партию');
      dailyStart(user.id, day);
      return startSolo(user, { kind: 'daily', day }, `Расклад дня · ${day.slice(8)}.${day.slice(5, 7)}`, [{ level: 4 }], 1, false, { rnd: seededRnd(dealSeed(day)) });
    },
    /** Испытание недели: особые домашние правила, два бота, до 500. Награда — раз в неделю. */
    playWeekly(user) {
      const w = weeklyOf(moscow().day);
      return startSolo(user, { kind: 'weekly', key: w.key, title: w.title, prize: w.prize }, `Испытание: ${w.title}`, [{ level: 3 }, { level: 3 }], 500, false, { house: w.house });
    },

    /** Дуэль с «тенью» игрока: бот подражает его манере по статистике (нужно 10+ партий). */
    playShadow(user, { login } = {}) {
      const target = usersDb.byLogin(String(login || '')) || fail('Такого игрока нет');
      const s = statsDb.get(target.id) || {};
      if ((Number(s.games) || 0) < 10) fail('Тень появляется после 10 партий игрока');
      const sh = shadowStyle(s);
      return startSolo(user, { kind: 'shadow' }, `Тень: ${target.login}`, [{ level: sh.level, name: `Тень ${target.login}`.slice(0, 20), styleW: sh.w }], 500, false);
    },

    /** Испытание «Победи создателя»: дуэль до 1000 с персонажем-создателем. */
    playCreator(user) {
      return startSolo(user, { kind: 'creator' }, 'Испытание: Победи создателя', [{ persona: 'creator' }], 1000, false);
    },

    startGame(user) {
      const room = managed(user);
      if (room.game && !room.game.finished) fail('Игра уже идёт');
      if (room.members.length < 2) fail('Нужно минимум 2 игрока');
      if (room.teams && room.members.length !== 4) fail('Командная игра 2×2 — нужно ровно 4 игрока (люди или боты)');
      room.game = E.newGame(room.members, { target: room.target || 1000, chaos: !!room.chaos, house: room.house || [], teams: !!room.teams });
      room.replay = []; room.replayKey = null;
      room.game.startedAt = Date.now();
      room.recorded = false;
      room.cut = null;
      E.startRound(room.game);
      afterGameChange(room);
      push(room); pushLobby();
    },

    nextRound(user) {
      const room = mine(user);
      const g = gameOf(room);
      if (room.mode?.kind === 'daily') fail('Расклад дня — это один раунд. Результат уже в таблице дня');
      if (!g.state?.roundOver) fail('Раунд ещё идёт');
      if (room.cut) return; // уже ждём, пока подснимут колоду
      const seat = cutterSeat(g);
      if (seat < 0) { E.startRound(g); afterGameChange(room); push(room); return; }
      // Перед сдачей живой игрок подснимает колоду (колесо фортуны 1–107). Не крутит 30 секунд — подснимаем за него.
      room.cut = { seat, until: Date.now() + CUT_WAIT };
      push(room);
    },

    /** Подснять колоду: n — сколько карт сверху уйдёт под низ (1–107; без n — случайно). */
    cutDeck(user, { n } = {}) {
      const room = mine(user);
      const g = gameOf(room);
      if (!room.cut) fail('Сейчас не нужно подснимать');
      if (g.players[room.cut.seat]?.id !== memberId(user.id)) fail('Колоду подснимает другой игрок');
      doCut(room, n);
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
    discard: (user, { cardId } = {}) => play(user, (g, id) => {
      // Тренер смотрит позицию до сброса, но считает уже после ответа игроку — ход не тормозит.
      const snap = g.state?.phase === 'play' ? structuredClone({ players: g.players, state: g.state, round: g.round }) : null;
      const r = E.discard(g, id, cardId);
      if (snap) setImmediate(() => {
        snap.coach = g.coach; coachNote(snap, id, cardId, user); g.coach = snap.coach;
        if (isAdmin(user)) recordMove(snap, snap.players.findIndex(p => p.id === id), cardId); // «Создатель» учится на ходах автора
      });
      return r;
    }),
    undo: (user) => play(user, (g, id) => E.undo(g, id)),

    /** Отложить партию: все возвращаются в лобби, стол сохраняется целиком до продолжения. */
    pauseGame(user) {
      const room = managed(user);
      const g = gameOf(room);
      if (g.finished) fail('Партия уже окончена');
      pause(room, `${user.login} откладывает партию`);
      for (const m of room.members) {
        const uid = !m.bot && Number(m.id.slice(2));
        if (uid && uid !== user.id) notifyTg(uid, 'pause:' + room.id, `${user.login} отложил партию «${room.name}». Продолжить можно с любого устройства — из лобби, раздел «Мои партии»: ${siteUrl()}`, 60);
      }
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
      if (!online.has(friendId)) {
        // Друг не в сети — зовём через Telegram, если он привязан.
        if (canNotify(friendId)) {
          notifyTg(friendId, 'invite:' + room.id, `${user.login} зовёт вас за стол «${room.name}» в «Тысяче Благого»: ${roomLink(room.id)}`, 5);
          return { via: 'telegram' };
        }
        fail('Друг не в сети и не привязал Telegram: отправьте ему ссылку на стол');
      }
      io.to('user:' + friendId).emit('invite', { from: user.login, roomId: room.id, roomName: room.name });
    },

    /** Ставка на собственную победу: до начала партии, 10–500 фишек, одна на игрока. */
    betSelf(user, { stake } = {}) {
      const room = mine(user);
      if (room.game && !room.game.finished && (room.game.round > 1 || room.game.state?.turnInfo?.drew)) fail('Ставку на себя можно сделать только до начала партии');
      const n = Math.floor(Number(stake));
      if (!(n >= 10 && n <= 500)) fail('Ставка — от 10 до 500 фишек');
      room.selfBets ||= {};
      if (room.selfBets[user.id]) fail('Вы уже поставили на себя');
      if (W.chipsOf(user.id) < n) fail('Не хватает фишек');
      W.addChips(user.id, -n);
      room.selfBets[user.id] = n;
      room.chat.push({ name: '🎲', text: `${user.login} ставит ${n} фишек на свою победу`, at: Date.now() });
      push(room);
      return { chips: W.chipsOf(user.id) };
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
    /** Временный пароль для игрока, который забыл свой и не привязал Telegram. Старые сессии закрываются. */
    'god:password': async ({ userId }) => {
      const u = usersDb.byId(userId) || fail('Нет пользователя');
      if (isAdmin(u)) fail('Пароль администратора так не меняется');
      const temp = String(crypto.randomInt(10000000, 100000000));
      await resetPassword(u, temp);
      io.to('user:' + userId).disconnectSockets(true);
      return { password: temp };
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
      const failed = e => {
        const expected = e instanceof RoomError || e instanceof E.GameError;
        if (!expected) console.error(e);
        reply(cb, { ok: false, error: expected ? e.message : 'Ошибка сервера' });
      };
      try {
        const out = fn(payloadArg || {});
        if (out && typeof out.then === 'function') out.then(v => reply(cb, { ok: true, ...(v || {}) }), failed);
        else reply(cb, { ok: true, ...(out || {}) });
      } catch (e) { failed(e); }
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
    // Зритель: смотреть идущую партию (не за своим столом).
    let watching = null;
    socket.on('watch', wrap(({ roomId } = {}) => {
      const room = rooms.get(roomId) || fail('Стол не найден');
      if (!room.game || room.paused) fail('Партия не идёт');
      if (isMember(room, user.id)) fail('Это ваш стол');
      if (watching) socket.leave('watch:' + watching);
      watching = room.id;
      socket.join('watch:' + room.id);
      socket.emit('watch', watchPayload(room));
      pushLobby();
      return { chips: W.chipsOf(user.id) };
    }));
    // Комментарий зрителя: игрокам он придёт в чат после конца раунда (чтобы не подсказывать), зрителям — сразу.
    let commentedAt = 0;
    socket.on('comment', wrap(({ text } = {}) => {
      const room = rooms.get(watching) || fail('Вы не смотрите партию');
      if (Date.now() - commentedAt < 3000) fail('Не так часто');
      const t = cleanText(text, 200) || fail('Пустой комментарий');
      commentedAt = Date.now();
      room.comments = [...(room.comments || []), { name: user.login, text: t }].slice(-20);
      io.to('watch:' + room.id).emit('comment', { from: user.login, text: t });
    }));
    socket.on('unwatch', wrap(() => { if (watching) socket.leave('watch:' + watching); watching = null; pushLobby(); }));
    socket.on('bet', wrap(({ seat, stake } = {}) => {
      const room = rooms.get(watching) || fail('Вы не смотрите партию');
      let r;
      try { r = W.placeBet(room, user, Number(seat), stake); } catch (e) { if (e instanceof W.BetError) fail(e.message); throw e; }
      push(room);
      return r;
    }));
    // Голосовое сообщение за столом: до 10 секунд, не хранится — сразу всем за столом и зрителям.
    let voicedAt = 0;
    socket.on('voice', wrap(({ data, mime } = {}) => {
      const room = roomOfUser(user.id) || fail('Вы не за столом');
      if (Date.now() - voicedAt < 4000) fail('Не так часто');
      if (typeof data !== 'string' || data.length > 160_000 || !/^[A-Za-z0-9+/=]+$/.test(data)) fail('Слишком длинное сообщение — до 10 секунд');
      const type = /^audio\/(webm|ogg|mp4|mpeg|aac)(;.*)?$/.test(String(mime)) ? String(mime).slice(0, 40) : 'audio/webm';
      voicedAt = Date.now();
      const msg = { from: user.login, data, mime: type, at: Date.now() };
      for (const uidN of humans(room)) io.to('user:' + uidN).emit('voice', msg);
      io.to('watch:' + room.id).emit('voice', msg);
    }));
    // Реакции: игроки и зрители, не чаще раза в полторы секунды.
    let reactedAt = 0;
    socket.on('react', wrap(({ id } = {}) => {
      if (Date.now() - reactedAt < 1500) fail('Не так часто');
      const room = roomOfUser(user.id) || rooms.get(watching) || fail('Вы не за столом');
      const r = W.reactionFor(user.id, id) || fail('Эта реакция ещё не открыта');
      reactedAt = Date.now();
      const seat = room.game ? room.game.players.findIndex(p => p.id === memberId(user.id)) : -1;
      const msg = { from: user.login, seat, e: r.e };
      for (const uidN of humans(room)) io.to('user:' + uidN).emit('reaction', msg);
      io.to('watch:' + room.id).emit('reaction', msg);
    }));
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
