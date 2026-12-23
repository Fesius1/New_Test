// Сквозная проверка на живом сервере: аккаунты, лобби, полная партия живых игроков с ботом,
// статистика и достижения, оформление, отключение игрока, God Eye, вход через Telegram.
//   npm run e2e
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { io } from 'socket.io-client';
import { bestMelds } from '../shared/analysis.js';
import { planExtension, OPEN_MIN } from '../shared/rules.js';
import { signInitData } from '../server/telegram.js';

const PORT = 3400 + Math.floor(Math.random() * 500);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), '1000play-e2e-'));
const TG_TOKEN = '123456:e2e-test-token';
const SETUP = 'e2e-setup-token';

const results = [];
/** Ответ сервера ok, иначе — ошибка с его текстом. */
const okE = (r, msg = '') => assert.ok(r.ok, `${msg} ${r.error || ''}`.trim());
const check = async (name, fn) => {
  const t0 = Date.now();
  try { await fn(); results.push(['✓', name, '', Date.now() - t0]); }
  catch (e) { results.push(['✗', name, e.message, Date.now() - t0]); }
};

// ---------- сервер ----------
const server = spawn(process.execPath, ['server/index.js'], {
  cwd: new URL('..', import.meta.url).pathname,
  env: { ...process.env, PORT: String(PORT), DATA_DIR: DATA, ADMIN_SETUP_TOKEN: SETUP, TELEGRAM_BOT_TOKEN: TG_TOKEN, PUBLIC_URL: '', BOT_DELAY_MS: '30', NODE_ENV: 'test' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', d => { serverLog += d; });
server.stderr.on('data', d => { serverLog += d; });
for (let i = 0; i < 50 && !serverLog.includes('слушает'); i++) await new Promise(r => setTimeout(r, 100));

// ---------- клиент ----------
class Client {
  constructor(login) { this.login = login; this.cookie = ''; this.room = null; this.lobby = []; this.unlocked = []; }
  async api(p, body) {
    const res = await fetch(BASE + p, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', cookie: this.cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    return res.json();
  }
  connect() {
    return new Promise((resolve, reject) => {
      this.socket = io(BASE, { extraHeaders: { cookie: this.cookie }, transports: ['websocket'], forceNew: true });
      this.socket.on('room', r => { this.room = r; this.onRoom?.(r); });
      this.socket.on('lobby', l => { this.lobby = l; });
      this.myGames = [];
      this.socket.on('myGames', l => { this.myGames = l; });
      this.socket.on('unlocked', a => this.unlocked.push(a.id));
      this.invites = []; this.requests = [];
      this.socket.on('invite', i => this.invites.push(i));
      this.socket.on('friendRequest', f => this.requests.push(f));
      this.watch = null; this.reactions = [];
      this.socket.on('watch', w => { this.watch = w; });
      this.socket.on('reaction', r => this.reactions.push(r));
      this.socket.on('connect', resolve);
      this.socket.on('connect_error', reject);
    });
  }
  /** Событие на сервер. Если сервер просит не торопиться (лимит частоты), ждём и повторяем, как живой игрок. */
  async emit(ev, p = {}) {
    for (let attempt = 0; ; attempt++) {
      const res = await new Promise(r => this.socket.timeout(8000).emit(ev, p, (err, out) => {
        if (err) console.log('   [нет ответа]', this.login, ev, this.socket.connected ? 'соединение есть' : 'соединения нет');
        r(err ? { ok: false, error: 'нет ответа' } : out);
      }));
      if (res.ok || !/Слишком часто/.test(res.error || '') || attempt >= 5) return res;
      await new Promise(r => setTimeout(r, 1000));
    }
  }
  close() { this.socket?.disconnect(); }
}
const wait = (cond, ms = 15000, label = '') => new Promise((resolve, reject) => {
  const t0 = Date.now();
  const tick = () => { if (cond()) resolve(); else if (Date.now() - t0 > ms) reject(new Error('таймаут ожидания ' + label)); else setTimeout(tick, 20); };
  tick();
});

/** Автоигра за человека через сокет: тот же протокол, что у браузера. */
function autoplay(c) {
  let busy = false;
  c.trace = [];
  c.onRoom = async room => {
    const g = room?.game;
    c.trace.push(`${busy ? 'B' : '-'} r${g?.round} t${g?.state?.turn} ${g?.state?.phase} you${g?.you} over${g?.state?.roundOver}`);
    if (c.trace.length > 12) c.trace.shift();
    if (busy || !g || g.finished || !g.state) return;
    if (g.state.roundOver) {
      busy = true;
      // Подснять колоду, если колесо досталось этому игроку.
      if (room.cut && room.cut.seat === g.you) await c.emit('cutDeck', { n: 1 + Math.floor(Math.random() * 107) });
      else await c.emit('nextRound');
      busy = false;
      setTimeout(() => c.onRoom?.(c.room), 0);
      return;
    }
    if (g.state.turn !== g.you) return;
    busy = true;
    try {
      const me = g.players[g.you];
      const dbg = (...x) => { if (globalThis.DEBUG_AUTOPLAY && (globalThis.DEBUG_N = (globalThis.DEBUG_N || 0) + 1) < 30) console.log('   ·', c.login, ...x); };
      dbg('ход', g.state.phase, 'рука', me.hand?.length);
      if (g.state.phase === 'draw') { const r = await c.emit('draw'); dbg('draw', JSON.stringify(r)); return; }
      const hand = me.hand;
      const best = bestMelds(hand);
      let melds = best.melds;
      while (melds.length && melds.reduce((a, m) => a + m.cards.length, 0) >= hand.length) melds = melds.slice(0, -1);
      const total = melds.reduce((a, m) => a + m.value, 0);
      let opened = me.opened;
      if (melds.length && (opened || total >= OPEN_MIN)) {
        const r = await c.emit('meld', { groups: melds.map(m => ({ type: m.type, cards: m.cards.map(x => x.id) })) });
        dbg('meld', JSON.stringify(r));
        if (r.ok) opened = true;
      }
      let st = c.room.game.state;
      let myHand = c.room.game.players[g.you].hand;
      if (opened) {
        for (const card of [...myHand]) {
          if (myHand.length <= 1) break;
          for (const m of st.melds) {
            if (m.closed) continue; // закрытый сет не дополняется
            const plan = planExtension(m, [card]);
            if (!plan.ok) continue;
            const r = await c.emit('addToMeld', { meldId: m.id, low: plan.low.map(x => x.id), high: plan.high.map(x => x.id) });
            if (r.ok) { st = c.room.game.state; myHand = c.room.game.players[g.you].hand; break; }
          }
        }
      }
      const pen = x => (x.joker ? -1 : x.rank === 1 || x.rank >= 10 ? 10 : 5);
      const card = [...myHand].sort((a, b) => pen(b) - pen(a))[0];
      const d = await c.emit('discard', { cardId: card.id });
      dbg('discard', card.id, JSON.stringify(d));
      if (!d.ok && (c.fails = (c.fails || 0) + 1) <= 3) console.log('  [сброс отклонён]', c.login, d.error, 'рука:', myHand.map(x => x.id).join(','), 'карта', card.id);
    } catch (e) {
      if (!c.errLogged) { c.errLogged = true; console.log('  [автоигрок]', c.login, e.stack.split('\n').slice(0, 4).join(' | ')); }
    } finally {
      busy = false;
      // Как живой игрок: следующее действие не раньше чем через мгновение (сервер защищён от флуда).
      setTimeout(() => c.onRoom?.(c.room), 120);
    }
  };
}

// ================== сценарии ==================
const A = new Client('Анна_e2e');
const B = new Client('Борис_e2e');
const C = new Client('Вика_e2e');

await check('регистрация, повторный логин запрещён, резерв логина админа', async () => {
  assert.equal((await A.api('/api/register', { login: A.login, password: 'secret1' })).ok, true);
  assert.equal((await new Client().api('/api/register', { login: A.login, password: 'x123456' })).ok, false);
  assert.equal((await new Client().api('/api/register', { login: A.login.toUpperCase(), password: 'x123456' })).ok, false, 'кириллица без учёта регистра');
  assert.equal((await new Client().api('/api/register', { login: 'Fesius', password: 'x123456' })).ok, false);
  assert.equal((await new Client().api('/api/register', { login: 'ab', password: 'x123456' })).ok, false, 'короткий логин');
  assert.equal((await new Client().api('/api/register', { login: 'Нормальный', password: '123' })).ok, false, 'короткий пароль');
  await B.api('/api/register', { login: B.login, password: 'secret2' });
  await C.api('/api/register', { login: C.login, password: 'secret3' });
});

await check('вход/выход: неверный пароль, сессия, выход', async () => {
  const x = new Client();
  assert.equal((await x.api('/api/login', { login: A.login, password: 'wrong' })).ok, false);
  assert.equal((await x.api('/api/login', { login: A.login.toUpperCase(), password: 'secret1' })).ok, true, 'логин без учёта регистра');
  assert.equal((await x.api('/api/me')).user.login, A.login);
  await x.api('/api/logout', {});
  assert.equal((await x.api('/api/me')).user, null);
});

await check('личный кабинет: профиль, статистика, 184 достижения, колоды/рубашки/столы', async () => {
  const p = await A.api('/api/me');
  assert.equal(p.achievements.length, 184);
  assert.ok(p.decks.some(d => d.id === 'russian') && p.decks.some(d => d.id === 'mine'));
  assert.equal(p.settings.deck, 'mine', 'колода игрока — по умолчанию');
  assert.ok(p.backs.length >= 50 && p.tables.length === 15);
  assert.ok(p.backs.filter(b => b.group === 'secret').every(b => b.name === '???'), 'секретные рубашки скрыты');
  assert.equal(p.stats.games, 0);
});

await check('оформление: смена колоды и рубашки, закрытые стол/рубашка не выбираются', async () => {
  assert.equal((await A.api('/api/settings', { deck: 'classic' })).settings.deck, 'classic');
  assert.equal((await A.api('/api/settings', { back: 'back-art-deco' })).ok, true);
  assert.equal((await A.api('/api/settings', { table: 'space' })).ok, false);
  assert.equal((await A.api('/api/settings', { back: 'wins_100' })).ok, false);
  assert.equal((await A.api('/api/settings', { deck: 'нет-такой' })).ok, false);
  await A.api('/api/settings', { deck: 'russian' });
  // витрина: неполученные достижения отбрасываются, пустая витрина — допустима
  assert.deepEqual((await A.api('/api/settings', { showcase: ['wins_100', 'нет-такого'] })).settings.showcase, []);
  assert.equal((await A.api('/api/settings', { subtitle: 'wins_100' })).ok, false, 'неполученный титул не ставится');
  assert.equal((await A.api('/api/settings', { subtitle: 'rank' })).settings.subtitle, 'rank');
  const me = await A.api('/api/me');
  assert.ok(me.flair && Array.isArray(me.flair.medals) && Array.isArray(me.flair.show), 'витрина в профиле');
  const lb = await A.api('/api/leaderboard');
  assert.ok(Array.isArray(lb.medals) && lb.medals.length === 12, 'номинации живых медалей');
});

await check('сокет без входа отклоняется', async () => {
  await assert.rejects(new Client().connect());
});

await A.connect(); await B.connect(); await C.connect();
await check('друзья: заявка, принятие, статус в сети, приглашение за стол, удаление', async () => {
  assert.equal((await A.emit('friendAdd', { login: 'нет-такого-логина' })).ok, false);
  assert.equal((await A.emit('friendAdd', { login: A.login })).ok, false, 'себя нельзя');
  const r = await A.emit('friendAdd', { login: B.login.toUpperCase() });
  assert.ok(r.ok && r.status === 'outgoing', 'логин без учёта регистра');
  await wait(() => B.requests.some(f => f.login === A.login), 5000, 'заявка дошла');
  assert.equal((await A.emit('friendAdd', { login: B.login })).ok, false, 'повторная заявка');
  const fb = await B.emit('friends');
  const inc = fb.friends.find(f => f.login === A.login);
  assert.equal(inc.status, 'incoming');
  assert.ok((await B.emit('friendAccept', { id: inc.id })).ok);
  const fa = await A.emit('friends');
  const fr = fa.friends.find(f => f.login === B.login);
  assert.ok(fr.status === 'friend' && fr.online, 'друг в сети');
  assert.equal((await A.emit('inviteFriend', { id: fr.id })).ok, false, 'без стола позвать нельзя');
  const room = await A.emit('createRoom', { name: 'Для друга', maxPlayers: 2 });
  assert.ok((await A.emit('inviteFriend', { id: fr.id })).ok);
  await wait(() => B.invites.some(i => i.roomId === room.roomId && i.from === A.login), 5000, 'приглашение дошло');
  assert.equal((await C.emit('inviteFriend', { id: fr.id })).ok, false, 'чужого друга не позвать');
  assert.ok((await A.emit('leaveRoom')).ok);
  // удалить и снова подружиться встречной заявкой
  assert.ok((await B.emit('friendRemove', { id: inc.id })).ok);
  assert.ok((await A.emit('friendAdd', { login: B.login })).ok);
  assert.equal((await B.emit('friendAdd', { login: A.login })).status, 'friend', 'встречная заявка = дружба');
});

await check('аватарки: галерея, закрытая не ставится, фото проверяется и отдаётся', async () => {
  const p = await A.api('/api/me');
  assert.ok(p.avatars.length >= 30);
  const fox = (await A.api('/api/avatar', { id: 'fox' })).avatar;
  assert.ok(fox.url === '/avatars/fox.webp' || fox.emoji === '🦊', 'лиса: картинка или эмодзи');
  assert.equal((await A.api('/api/avatar', { id: 'trophy' })).ok, false, 'аватарка за 100 побед закрыта');
  assert.equal((await A.api('/api/avatar/photo', { data: 'data:image/webp;base64,' + Buffer.from('<script>').toString('base64') })).ok, false, 'не картинка');
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(20)]);
  const r = await A.api('/api/avatar/photo', { data: 'data:image/webp;base64,' + webp.toString('base64') });
  assert.ok(r.ok && r.avatar.url.startsWith('/avatars/u/'), 'фото сохранено');
  const res = await fetch(BASE + r.avatar.url);
  assert.equal(res.status, 200);
  assert.equal((await A.api('/api/me')).flair.avatar.url, r.avatar.url, 'аватарка в витрине');
  assert.ok((await A.api('/api/avatar', { id: 'none' })).ok);
});

await check('одиночная игра: кампания открывается по порядку, этап сразу начинает партию с персонажами', async () => {
  const s = await C.emit('solo');
  assert.ok(s.ok && s.campaign.length === 10 && s.ladder === 1);
  assert.equal((await C.emit('playCampaign', { stage: 2 })).ok, false, 'второй этап закрыт');
  const r = await C.emit('playCampaign', { stage: 1 });
  assert.ok(r.ok, r.error);
  await wait(() => C.room?.game?.state, 8000, 'партия кампании');
  assert.ok(C.room.game.players.some(p => p.name === 'Бабушка Зина'));
  assert.ok(!C.lobby.some(x => x.id === r.roomId), 'стол кампании не виден в лобби');
  assert.ok((await C.emit('pauseGame')).ok);
  await wait(() => C.room === null, 8000, 'вышли');
  const del = await C.emit('deleteGame', { roomId: r.roomId });
  assert.ok(del.ok, del.error);
});

await check('зритель: смотрит чужую партию, видит шансы, ставит фишки, реакция доходит до игрока', async () => {
  const g = await C.emit('playLadder');
  assert.ok(g.ok, g.error);
  await wait(() => C.room?.game?.state, 8000, 'партия лестницы');
  const w = await A.emit('watch', { roomId: g.roomId });
  assert.ok(w.ok, w.error);
  await wait(() => A.watch?.game, 5000, 'зрителю пришёл стол');
  assert.ok(A.watch.chances.length === 2 && A.watch.game.players.every(p => !p.hand), 'шансы есть, рук не видно');
  assert.equal((await C.emit('bet', { seat: 0, stake: 50 })).ok, false, 'игрок не ставит');
  const bet = await A.emit('bet', { seat: 1, stake: 50 });
  assert.ok(bet.ok && bet.bet.odds >= 1.1, bet.error);
  assert.ok((await A.emit('react', { id: 'like' })).ok);
  await wait(() => C.reactions.some(r => r.from === A.login), 5000, 'реакция дошла');
  assert.ok((await A.emit('unwatch')).ok);
  assert.ok((await C.emit('pauseGame')).ok);
  await wait(() => C.room === null, 8000);
  const chipsBefore = (await A.api('/api/me')).chips;
  assert.ok((await C.emit('deleteGame', { roomId: g.roomId })).ok);
  assert.equal((await A.api('/api/me')).chips, chipsBefore + 50, 'стол удалён — ставка вернулась');
});

await check('клуб и кубок: создание, вступление по коду, набор в кубок и выход', async () => {
  const club = await A.api('/api/club/create', { name: 'Благие e2e' });
  assert.ok(club.ok, club.error);
  const joined = await B.api('/api/club/join', { code: club.club.code });
  assert.ok(joined.ok && joined.club.members.length === 2);
  const comp = await A.api('/api/compete');
  assert.ok(comp.ok && comp.club.name === 'Благие e2e' && comp.season && comp.elo);
  const cup = await A.emit('cupCreate', { name: 'Кубок e2e', size: 4, clubOnly: true });
  assert.ok(cup.ok, cup.error);
  assert.equal((await C.emit('cupJoin', { id: cup.cup.id })).ok, false, 'не член клуба — нельзя');
  assert.ok((await B.emit('cupJoin', { id: cup.cup.id })).ok);
  assert.ok((await B.emit('cupLeave', { id: cup.cup.id })).ok);
  assert.ok((await A.emit('cupLeave', { id: cup.cup.id })).ok, 'создатель отменяет кубок');
  assert.ok((await B.api('/api/club/leave', {})).ok);
});

let roomId;
await check('лобби: создание стола, он виден другим, вход, заполненный стол, выход и возврат', async () => {
  const r = await A.emit('createRoom', { name: 'Проверка e2e', maxPlayers: 3 });
  assert.ok(r.ok);
  roomId = r.roomId;
  assert.equal((await A.emit('createRoom', { name: 'второй' })).ok, false, 'нельзя за два стола');
  await wait(() => B.lobby.some(x => x.id === roomId));
  assert.ok((await B.emit('joinRoom', { roomId })).ok);
  assert.equal((await B.emit('addBot', { level: 5 })).ok, false, 'бота добавляет только управляющий');
  assert.ok((await A.emit('addBot', { level: 5 })).ok);
  assert.equal((await C.emit('joinRoom', { roomId })).ok, false, 'стол заполнен');
  assert.ok((await B.emit('leaveRoom')).ok);
  assert.ok((await C.emit('joinRoom', { roomId })).ok, 'освободилось место');
  assert.ok((await A.emit('removeMember', { memberId: C.room.me })).ok, 'управляющий убирает игрока');
  await wait(() => C.room === null);
  const bot = A.room.members.find(m => m.bot);
  assert.ok((await A.emit('removeMember', { memberId: bot.id })).ok);
  assert.ok((await B.emit('joinRoom', { roomId })).ok);
  assert.ok((await A.emit('addBot', { level: 4 })).ok);
  assert.equal(A.room.members.length, 3);
  assert.ok(A.room.flair && Object.keys(A.room.flair).length === 2, "витрина людей за столом");
  assert.ok((await A.emit('chat', { text: 'привет <b>всем</b>' })).ok);
  await wait(() => B.room?.chat.some(m => m.text.includes('привет')));
  assert.ok(!B.room.chat.at(-1).text.includes('<'), 'html в чате вычищен');
});

await check('чужие руки не видны, ход вне очереди отклоняется', async () => {
  assert.equal((await B.emit('startGame')).ok, false, 'начать может только создатель');
  assert.ok((await A.emit('startGame')).ok);
  await wait(() => A.room?.game && B.room?.game);
  const g = A.room.game;
  assert.ok(g.players.filter((p, i) => i !== g.you).every(p => p.hand === undefined));
  const notMine = g.state.turn === g.you ? B : A;
  assert.equal((await notMine.emit('discard', { cardId: 'x' })).ok, false);
  assert.equal((await A.emit('meld', { groups: [{ type: 'set', cards: ['0S1', '1S1', '0H1'] }] })).ok, false, 'подделка карт не проходит');
});

await check('полная партия до 1000: два человека + бот Мастер', async () => {
  autoplay(A); autoplay(B);
  A.onRoom(A.room); B.onRoom(B.room);
  let last = '';
  let same = 0;
  await wait(() => {
    const g = A.room?.game;
    const key = g && JSON.stringify([g.round, g.state?.turn, g.state?.phase, g.state?.deck, g.state?.bridge.length, g.players.map(p => p.cards)]);
    same = key === last ? same + 1 : 0;
    last = key;
    if (same === 500) globalThis.DEBUG_AUTOPLAY = true;
    if (same === 500) console.log('  [застой]', key, 'ходит', g.players[g.state.turn].name, '\n  A:', A.trace.join(' / '), '\n  B:', B.trace.join(' / '));
    return g?.finished;
  }, 240000);
  const g = A.room.game;
  assert.ok(g.winners.length >= 1);
  assert.ok(g.players.some(p => p.total >= 1000));
});

await check('после партии: статистика, достижения с уведомлениями, рейтинг', async () => {
  await new Promise(r => setTimeout(r, 300));
  const pa = await A.api('/api/me');
  const pb = await B.api('/api/me');
  assert.equal(pa.stats.games, 1);
  assert.equal(pb.stats.games, 1);
  assert.equal(pa.stats.wins + pb.stats.wins <= 1 + (A.room.game.winners.length > 1 ? 1 : 0), true);
  assert.ok(pa.stats.rounds >= 1 && pa.stats.rounds === pb.stats.rounds, 'раунды посчитаны обоим');
  const got = pa.achievements.filter(a => a.unlocked).map(a => a.id);
  assert.ok(got.includes('first_open'), 'Открытие: ' + got.join(','));
  assert.ok(A.unlocked.includes('first_open'), 'пришло уведомление');
  const hist = await A.api('/api/history');
  assert.equal(hist.games.length, 1, 'партия в истории');
  const rp = await A.api('/api/replay/' + hist.games[0].replay_id);
  assert.ok(rp.ok && rp.replay.frames.length > 10, 'реплей записан');
  assert.equal((await A.api('/api/h2h')).opponents[0].login, B.login, 'личные встречи');
  const comp = await A.api('/api/compete');
  assert.ok(comp.elo.games === 1 && comp.season.games === 1, 'Эло и сезон после партии');
  const col = await A.api('/api/collect');
  assert.ok(col.album && col.travel.reached >= 1, 'альбом и первая остановка');
  const pz = await A.api('/api/puzzle');
  assert.ok(pz.puzzle && pz.puzzle.hand.length >= 5, 'задача дня');
  const ans = await A.api('/api/puzzle', { card: pz.puzzle.hand[0].id });
  assert.ok(ans.ok && ans.puzzle.answered, 'ответ принят');
  const lb = await A.api('/api/leaderboard');
  assert.ok(lb.leaderboard.some(x => x.login === A.login));
});

await check('отключение игрока: управляющий заменяет его ботом, партия продолжается', async () => {
  A.onRoom = null; B.onRoom = null;
  assert.ok((await A.emit('startGame')).ok);
  await wait(() => B.room?.game && !B.room.game.finished && B.room.game.round === 1);
  B.close();
  await wait(() => A.room.members.some(m => m.name === B.login && !m.online));
  const seat = A.room.game.players.findIndex(p => p.name === B.login);
  assert.equal((await C.emit('replaceWithBot', { seat })).ok, false, 'посторонний не может');
  assert.ok((await A.emit('replaceWithBot', { seat, level: 2 })).ok);
  assert.ok(A.room.game.players[seat].bot);
  await B.connect();
  await new Promise(r => setTimeout(r, 200));
  assert.equal(B.room, null, 'замещённый игрок больше не за столом');
  // «Партия продолжается»: после замены ходы идут (бот и A сменяют друг друга), раунд доигрывать не обязательно.
  autoplay(A); A.onRoom(A.room);
  let moves = 0, last = '';
  try {
    await wait(() => {
      const g = A.room.game, key = `${g.round}:${g.state?.turn}:${g.state?.bridge.length}:${g.state?.deck}`;
      if (key !== last) { moves++; last = key; }
      return moves >= 12 || g.finished;
    }, 60000);
  } finally { A.onRoom = null; }
});

await check('отложенные партии: две незаконченные партии, продолжение с того же места', async () => {
  // Автоигра из прошлых сценариев здесь не нужна: её ходы съедали бы лимит частоты запросов.
  for (const c of [A, B, C]) c.onRoom = null;
  await new Promise(r => setTimeout(r, 1500));
  // Освобождаем A от предыдущего стола.
  if (A.room) {
    if (A.room.game && !A.room.game.finished) okE(await A.emit('pauseGame'));
    else await A.emit('leaveRoom');
  }
  await wait(() => A.room === null, 15000, '#1');
  if (C.room) await C.emit('leaveRoom');
  // Партия 1: A + C + бот.
  const r1 = await A.emit('createRoom', { name: 'С братом', maxPlayers: 3 });
  assert.ok(r1.ok);
  okE(await C.emit('joinRoom', { roomId: r1.roomId }));
  await A.emit('addBot', { level: 3 });
  okE(await A.emit('startGame'));
  await wait(() => A.room?.game?.state, 15000, '#2');
  const snap1 = JSON.stringify({ round: A.room.game.round, hand: A.room.game.players[A.room.game.you].hand.map(c => c.id), bridge: A.room.game.state.bridge.map(c => c.id) });
  assert.equal((await C.emit('pauseGame')).ok, false, 'отложить может только управляющий');
  okE(await A.emit('pauseGame'));
  await wait(() => A.room === null && C.room === null, 15000, '#3');
  await wait(() => A.myGames.some(g => g.id === r1.roomId && g.paused), 15000, '#4');
  assert.ok(!A.lobby.some(r => r.id === r1.roomId), 'отложенный стол не виден в общем лобби');
  // Партия 2: A + бот, тоже откладываем.
  const r2 = await A.emit('createRoom', { name: 'С друзьями', maxPlayers: 4 });
  assert.ok(r2.ok, 'можно начать другую партию, пока первая отложена');
  await A.emit('addBot', { level: 2 });
  okE(await A.emit('startGame'));
  await wait(() => A.room?.game, 15000, '#5');
  assert.equal((await A.emit('resumeGame', { roomId: r1.roomId })).ok, false, 'сначала отложить текущую');
  okE(await A.emit('pauseGame'));
  await wait(() => A.myGames.length >= 2, 15000, '#6');
  // Продолжаем первую: всё на месте, C подсаживается автоматически.
  okE(await A.emit('resumeGame', { roomId: r1.roomId }));
  await wait(() => A.room?.id === r1.roomId && C.room?.id === r1.roomId, 15000, '#7');
  const g = A.room.game;
  assert.equal(JSON.stringify({ round: g.round, hand: g.players[g.you].hand.map(c => c.id), bridge: g.state.bridge.map(c => c.id) }), snap1, 'состояние сохранено');
  okE(await A.emit('pauseGame'));
  okE(await A.emit('deleteGame', { roomId: r2.roomId }));
  await wait(() => !A.myGames.some(g => g.id === r2.roomId) && A.myGames.some(g => g.id === r1.roomId), 15000, '#8');
});

let admin;
await check('God Eye: установка пароля по ссылке, все руки видны, правка очков, блокировка', async () => {
  admin = new Client('Fesius');
  const s = await admin.api('/api/admin-setup', { token: SETUP, password: 'adminpass' });
  assert.ok(s.ok && s.user.admin);
  assert.equal((await new Client().api('/api/admin-setup', { token: SETUP, password: 'другой1' })).ok, false, 'ссылка одноразовая');
  await admin.connect();
  const st = await admin.emit('god:state');
  assert.ok(st.ok && st.rooms.length >= 1);
  const room = st.rooms.find(r => r.id === roomId);
  assert.ok(room.game.players.every(p => Array.isArray(p.hand)), 'админ видит все руки');
  assert.ok(st.history.length >= 1, 'история партий');
  assert.equal((await A.emit('god:state')).ok === undefined || (await A.emit('god:state')).ok === false, true, 'обычный игрок не админ');
  if (!room.game.finished) assert.ok((await admin.emit('god:setTotal', { roomId, seat: 0, total: 500 })).ok);
  const cUser = st.users.find(u => u.login === C.login);
  assert.ok((await admin.emit('god:ban', { userId: cUser.id, banned: true })).ok);
  assert.equal((await new Client().api('/api/login', { login: C.login, password: 'secret3' })).ok, false, 'заблокированный не входит');
  await admin.emit('god:ban', { userId: cUser.id, banned: false });
  const np = await admin.emit('god:password', { userId: cUser.id });
  assert.ok(np.ok && /^\d{8}$/.test(np.password), 'временный пароль выдан');
  assert.equal((await new Client().api('/api/login', { login: C.login, password: np.password })).ok, true, 'вход с временным паролем');
  assert.equal((await new Client().api('/api/login', { login: C.login, password: 'secret3' })).ok, false, 'старый пароль больше не работает');
});

await check('Telegram: первый вход просит привязку, после входа — автовход, подделка отклоняется', async () => {
  const init = signInitData({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 777, first_name: 'Тест', username: 'tg_tester' }) }, TG_TOKEN);
  const t = new Client();
  const first = await t.api('/api/telegram', { initData: init });
  assert.ok(first.needLink && first.suggestedLogin === 'tg_tester');
  const linked = await t.api('/api/login', { login: B.login, password: 'secret2', initData: init });
  assert.ok(linked.ok && linked.token, 'токен для Telegram выдан');
  const again = await new Client().api('/api/telegram', { initData: init });
  assert.equal(again.user.login, B.login, 'автовход в привязанный аккаунт');
  assert.equal((await new Client().api('/api/telegram', { initData: init.replace('tg_tester', 'hacker') })).ok, false);
  const viaToken = await fetch(BASE + '/api/me', { headers: { authorization: `Bearer ${again.token}` } }).then(r => r.json());
  assert.equal(viaToken.user.login, B.login, 'вход по заголовку Authorization');
});

await check('Telegram: регистрация в один тап и «забыл пароль»', async () => {
  const init = signInitData({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 888, first_name: 'Новичок' }) }, TG_TOKEN);
  const t = new Client();
  const r = await t.api('/api/telegram/register', { initData: init, login: 'ТгНовичок' });
  assert.ok(r.ok && r.token && r.user.telegram, 'аккаунт создан и привязан');
  assert.equal((await new Client().api('/api/telegram/register', { initData: init, login: 'Второй' })).ok, false, 'второй раз нельзя');
  assert.equal((await new Client().api('/api/telegram', { initData: init })).user.login, 'ТгНовичок', 'дальше — автовход');
  const noTg = await new Client().api('/api/reset/request', { login: A.login });
  assert.ok(!noTg.ok && /не привязан Telegram/.test(noTg.error), 'без Telegram — понятный отказ: ' + noTg.error);
  const bad = await new Client().api('/api/reset/confirm', { login: 'ТгНовичок', code: '000000', password: 'новый123' });
  assert.ok(!bad.ok && /устарел/.test(bad.error), 'без запроса кода сменить пароль нельзя');
});

await check('подарки друзьям и семейное древо', async () => {
  const before = (await B.api('/api/me')).chips;
  const g = await A.api('/api/gift', { to: B.login, chips: 50, text: 'С праздником!' });
  if ((await A.emit('friends')).friends.some(f => f.login === B.login && f.status === 'friend')) {
    assert.ok(g.ok, 'подарок другу: ' + g.error);
    assert.equal((await B.api('/api/me')).chips, before + 50);
    assert.equal((await B.api('/api/gifts')).gifts[0].text, 'С праздником!');
  } else assert.equal(g.ok, false, 'не другу — нельзя');
  assert.equal((await A.api('/api/gift', { to: A.login, chips: 50 })).ok, false, 'себе нельзя');
  assert.equal((await A.api('/api/gift', { to: B.login, chips: 5000 })).ok, false, 'слишком много');
  assert.ok((await B.api('/api/inviter', { login: A.login })).ok, 'Б пришёл по приглашению А');
  assert.equal((await A.api('/api/inviter', { login: B.login })).ok, false, 'кольцо запрещено');
  const tree = (await A.api('/api/tree')).tree;
  assert.equal(tree.find(u => u.login === B.login).parent, tree.find(u => u.login === A.login).id);
});

await check('режимы: расклад дня, испытания, ставка на себя, домашние правила, команды, марафон', async () => {
  const D = new Client('Режимы' + Math.floor(Math.random() * 1e4));
  assert.ok((await D.api('/api/register', { login: D.login, password: 'secret9' })).ok);
  await D.connect();
  const ch = await D.api('/api/challenges');
  assert.ok(ch.weekly.title && ch.daily.score === null, 'испытания видны');
  const daily = await D.emit('playDaily');
  assert.ok(daily.ok, 'расклад дня начат: ' + daily.error);
  await D.emit('pauseGame');
  assert.equal((await D.emit('playDaily')).ok, false, 'вторая попытка расклада дня — нельзя (партия уже идёт)');
  const cr = await D.emit('playCreator');
  assert.ok(cr.ok, 'вызов создателю: ' + cr.error);
  await D.emit('pauseGame');
  assert.ok((await D.emit('playWeekly')).ok, 'испытание недели');
  await D.emit('pauseGame');
  const room = await D.emit('createRoom', { name: 'Дом', maxPlayers: 4, house: ['open50', 'nobridge', 'freebridge'], teams: true, marathon: 3 });
  assert.ok(room.ok);
  const bet = await D.emit('betSelf', { stake: 50 });
  assert.ok(bet.ok, 'ставка на себя: ' + bet.error);
  assert.equal((await D.emit('betSelf', { stake: 50 })).ok, false, 'вторая ставка нельзя');
  await D.emit('addBot', { level: 1 });
  const st = await D.emit('startGame');
  assert.equal(st.ok, false, 'команды — нужно 4 игрока');
  await D.emit('addBot', { level: 1 }); await D.emit('addBot', { level: 1 });
  assert.ok((await D.emit('startGame')).ok, 'команды 2×2 стартуют с четырьмя');
  const v = D.room.game;
  assert.ok(v.teams?.length === 2 && v.house.length === 2, 'команды и домашние правила в игре');
  assert.ok(D.room.marathon?.games === 3, 'марафон');
  await D.emit('pauseGame');
});

await check('учебник, подсказка, тень игрока', async () => {
  const t1 = await B.api('/api/tutorial', {});
  const t2 = await B.api('/api/tutorial', {});
  assert.ok(t1.ok && t1.reward === 100 && t2.reward === 0, 'награда за учебник — один раз');
  const h = await B.api('/api/hint', {});
  assert.ok(h.ok && h.paid === 0, 'новичку подсказка бесплатна');
  const sh = await B.emit('playShadow', { login: 'нет-такого' });
  assert.equal(sh.ok, false);
});

await check('музей рекордов, коллекция фигур, серия дней', async () => {
  const m = await A.api('/api/museum');
  assert.ok(m.ok && m.museum.length === 8, 'восемь витрин музея');
  assert.ok(m.museum.find(x => x.id === 'bestGame').top.length >= 1, 'после партий в музее есть рекорды');
  const col = await A.api('/api/collect');
  assert.equal(col.figureKeys.length, 12);
  const figs = Object.values(col.figures || {}).flat().length;
  assert.ok(figs >= 1, 'после партии — фигура в коллекции');
  const me = await A.api('/api/me');
  assert.ok(me.flair.streak >= 1, 'серия дней игры считается');
});

await check('день рождения: подарок раз в год и тортик на карточке', async () => {
  const today = new Date(Date.now() + 3 * 3600e3).toISOString().slice(5, 10); // по Москве
  assert.ok((await A.api('/api/settings', { birthday: today })).ok);
  const before = (await A.api('/api/me')).chips;
  assert.equal((await A.api('/api/settings', { birthday: '13-40' })).ok, false, 'неверная дата отклоняется');
  const me = await A.api('/api/me');
  assert.ok(me.flair.bday, 'тортик сегодня');
  const again = await A.api('/api/me');
  assert.equal(again.chips, me.chips, 'подарок только один раз');
  assert.ok(me.chips >= before, 'фишки не уменьшились');
});

await check('страницы и статика отдаются', async () => {
  for (const p of ['/', '/rules', '/godeye', '/manifest.webmanifest', '/shared/rules.js', '/shared/analysis.js', '/decks/russian/AS.webp', '/tables/oak.webp', '/badges/circus.webp']) {
    const r = await fetch(BASE + p);
    assert.equal(r.status, 200, p);
  }
});

await check('сервер не писал ошибок', async () => {
  assert.ok(!/Error|ошибка сервера/i.test(serverLog.replace(/\[telegram\][^\n]*/g, '')), serverLog.slice(-800));
});

for (const c of [A, B, C, admin]) c?.close();
server.kill();
fs.rmSync(DATA, { recursive: true, force: true });
for (const r of results) console.log(r[0], r[1], `(${(r[3] / 1000).toFixed(1)} с)`, r[2] ? `\n    ${r[2]}` : '');
const failed = results.filter(r => r[0] === '✗').length;
console.log(`\n${results.length - failed}/${results.length} сценариев прошли`);
process.exit(failed ? 1 : 0);
