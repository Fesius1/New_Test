import test from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../server/engine.js';
import { validateMeld, arrangements, planExtension, canSwapJoker } from '../shared/rules.js';
import { botStep } from '../server/bot/index.js';
import { bestMelds } from '../shared/analysis.js';

const c = (s, r, d = 0) => ({ id: `${d}${s}${r}`, suit: s, rank: r, joker: false });
const J = n => ({ id: `J${n}`, suit: null, rank: 0, joker: true, color: n % 2 ? 'red' : 'black' });

test('колода: 2×52 + 4 джокера (2 чёрных, 2 красных)', () => {
  const d = E.makeDeck();
  assert.equal(d.length, 108);
  assert.equal(new Set(d.map(x => x.id)).size, 108);
  assert.deepEqual(d.filter(x => x.joker).map(x => x.color), ['black', 'red', 'black', 'red']);
});

test('сеты', () => {
  assert.equal(validateMeld('set', [c('S', 7), c('H', 7), c('D', 7)]).value, 15);
  assert.equal(validateMeld('set', [c('S', 1), c('H', 1), c('D', 1), c('C', 1)]).value, 100);
  assert.equal(validateMeld('set', [c('S', 1), c('H', 1), J(0)]).value, 75, 'джокер в сете тузов = 25');
  assert.ok(!validateMeld('set', [c('S', 7), c('S', 7, 1), c('D', 7)]).ok, 'повтор масти');
  assert.ok(!validateMeld('set', [c('S', 7), c('H', 7), c('D', 7), c('C', 7), J(0)]).ok, '5 карт');
  assert.ok(!validateMeld('set', [c('S', 7), c('H', 7)]).ok, '2 карты');
});

test('последовательности: порядок, переход через туза, два круга', () => {
  assert.equal(validateMeld('seq', [c('H', 5), c('H', 6), c('H', 7)]).value, 15);
  assert.ok(validateMeld('seq', [c('H', 13), c('H', 1), c('H', 2)]).ok, 'K-A-2');
  assert.ok(validateMeld('seq', [c('H', 1), c('H', 2), c('H', 3)]).ok, 'A-2-3');
  assert.equal(validateMeld('seq', [c('H', 12), c('H', 13), c('H', 1)]).value, 30);
  assert.ok(!validateMeld('seq', [c('H', 7), c('H', 6), c('H', 5)]).ok, 'обратный порядок');
  assert.ok(!validateMeld('seq', [c('H', 5), c('H', 6), c('S', 7)]).ok, 'разные масти');
  assert.deepEqual(validateMeld('seq', [c('H', 5), J(0), c('H', 7)]).slots.map(s => s.as), [5, 6, 7]);
  assert.ok(validateMeld('seq', [c('H', 5), J(0), J(1), J(2)]).ok, '3 джокера можно');
  assert.ok(validateMeld('set', [c('H', 5), J(0), J(1), J(2)]).ok, 'сет: 1 карта + 3 джокера');
  assert.ok(!validateMeld('seq', [J(0), J(1), J(2)]).ok, 'нужна хотя бы одна обычная карта');
  const twoLaps = [];
  for (let i = 0; i < 26; i++) twoLaps.push(c('S', ((1 + i) % 13) + 1, i < 13 ? 0 : 1));
  assert.ok(validateMeld('seq', [...twoLaps, J(0), J(1), J(2), J(3)]).ok, '2..A..2..A + 4 джокера = 30 карт');
});

test('варианты выкладки: тип и место джокера на выбор игрока', () => {
  const a = arrangements([c('H', 5), J(0), J(1)]);
  assert.ok(a.some(x => x.type === 'set'));
  assert.ok(a.some(x => x.type === 'seq'));
  const b = arrangements([c('H', 5), c('H', 6), J(0)]).filter(x => x.type === 'seq');
  assert.deepEqual(b.map(x => x.slots.map(s => s.as)), [[5, 6, 7], [4, 5, 6]]);
});

test('план дополнения последовательности с обоих концов', () => {
  const m = { type: 'seq', slots: validateMeld('seq', [c('S', 5), c('S', 6), c('S', 7)]).slots };
  const p = planExtension(m, [c('S', 4), c('S', 8), c('S', 9)]);
  assert.ok(p.ok);
  assert.deepEqual(p.low.map(x => x.rank), [4]);
  assert.deepEqual(p.high.map(x => x.rank), [8, 9]);
  const q = planExtension(m, [J(0), c('S', 9)]);
  assert.deepEqual(q.high.map(x => x.id), ['J0', '0S9']);
  assert.ok(!planExtension(m, [c('S', 10)]).ok);
});

function game2() {
  const g = E.newGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], { rnd: () => 0 });
  E.startRound(g);
  return g;
}
const cur = g => ({ seat: g.state.turn, id: g.players[g.state.turn].id });

test('раздача 12/13, мост из одной карты, первый ход без добора', () => {
  const g = game2();
  const { seat, id } = cur(g);
  assert.equal(g.state.hands[seat].length, 13);
  assert.equal(g.state.hands[g.dealer].length, 12);
  assert.equal(g.state.bridge.length, 1);
  assert.throws(() => E.drawDeck(g, id), /уже взяли/);
});

test('мост — только после открытия; забираешь карту и всё после неё', () => {
  const g = game2();
  let { seat, id } = cur(g);
  E.discard(g, id, g.state.hands[seat][0].id);
  ({ seat, id } = cur(g));
  assert.throws(() => E.takeBridge(g, id, 0), /после открытия/);
  g.state.opened[seat] = true;
  const before = g.state.hands[seat].length;
  E.takeBridge(g, id, 0);
  assert.equal(g.state.hands[seat].length, before + 2);
  assert.equal(g.state.bridge.length, 0);
});

test('открытие 15+15, отказ при 15, чужие карты отклоняются', () => {
  const g = game2();
  const { seat, id } = cur(g);
  g.state.hands[seat] = [c('S', 2), c('H', 2), c('D', 2), c('S', 3), c('H', 3), c('D', 3), c('C', 5), c('C', 9)];
  const s2 = { type: 'set', cards: ['0S2', '0H2', '0D2'] };
  const s3 = { type: 'set', cards: ['0S3', '0H3', '0D3'] };
  assert.throws(() => E.meld(g, id, [s2]), /30/);
  assert.throws(() => E.meld(g, id, [{ type: 'set', cards: ['0S2', '0H2', 'XX'] }]), /нет у вас/);
  assert.throws(() => E.addToMeld(g, id, 1, { high: ['0C5'] }), /после открытия/);
  E.meld(g, id, [s2, s3]);
  assert.equal(g.state.melds.length, 2);
  assert.throws(() => E.addToMeld(g, id, 1, { high: ['0C5'] }), /достоинства/);
});

test('замена джокера', () => {
  const g = game2();
  const { seat, id } = cur(g);
  g.state.hands[seat] = [c('S', 10), c('S', 11), J(0), c('S', 12), c('C', 5)];
  E.meld(g, id, [{ type: 'seq', cards: ['0S10', '0S11', 'J0'] }]);
  const m = g.state.melds[0];
  assert.ok(!canSwapJoker(m, 'J0', c('H', 12)).ok);
  E.swapJoker(g, id, m.id, 'J0', '0S12');
  assert.ok(g.state.hands[seat].some(x => x.id === 'J0'));
  assert.equal(m.slots[2].card.id, '0S12');
});

test('нужен сброс; закрытие: +30 и ×2 за кантраме; в 1-м раунде без выкладок минуса нет', () => {
  const g = game2();
  const { seat, id } = cur(g);
  const other = 1 - seat;
  g.state.hands[seat] = [c('S', 10), c('H', 10), c('D', 10), c('C', 10), c('C', 5)];
  g.state.hands[other] = [J(0), c('S', 1)];
  assert.throws(() => E.meld(g, id, [{ type: 'set', cards: ['0S10', '0H10', '0D10', '0C10', '0C5'] }]), /./);
  E.meld(g, id, [{ type: 'set', cards: ['0S10', '0H10', '0D10', '0C10'] }]);
  E.discard(g, id, '0C5');
  const r = g.state.roundResult;
  assert.equal(r.winner, seat);
  assert.ok(r.kantrame);
  assert.equal(g.players[seat].total, (40 + 30) * 2);
  assert.equal(g.players[other].total, 0, 'первый раунд, нет выкладок — без минуса');
});

test('во 2-м раунде рука идёт в минус (туз −10, джокер −30)', () => {
  const g = game2();
  g.round = 2;
  const { seat, id } = cur(g);
  const other = 1 - seat;
  g.state.hands[seat] = [c('S', 10), c('H', 10), c('D', 10), c('C', 5), c('C', 6)];
  g.state.hands[other] = [J(0), c('S', 1)];
  g.state.deck = [c('D', 9, 1), c('D', 8, 1)]; // фиксированная колода: без совпадений с подставленными картами
  E.meld(g, id, [{ type: 'set', cards: ['0S10', '0H10', '0D10'] }]);
  E.discard(g, id, '0C5');
  const id2 = g.players[other].id;
  E.drawDeck(g, id2);
  E.discard(g, id2, g.state.hands[other].find(x => !x.joker && x.id !== '0S1').id);
  g.state.hands[seat] = [c('C', 6)];
  E.drawDeck(g, id);
  g.state.hands[seat] = [c('C', 6)];
  E.discard(g, id, '0C6');
  assert.ok(!g.state.roundResult.kantrame);
  assert.equal(g.players[seat].total, 30 + 30);
  assert.equal(g.players[other].total, -40);
});

test('колода кончилась — мост перемешан, последняя карта остаётся', () => {
  const g = game2();
  let { seat, id } = cur(g);
  const d = g.state.hands[seat][0];
  E.discard(g, id, d.id);
  g.state.deck = [];
  ({ id } = cur(g));
  E.drawDeck(g, id);
  assert.deepEqual(g.state.bridge.map(x => x.id), [d.id]);
  assert.equal(g.state.deck.length, 0);
});

test('выбывание игрока и замена ботом', () => {
  const g = E.newGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }], { rnd: () => 0 });
  E.startRound(g);
  const { seat } = cur(g);
  E.removePlayer(g, seat);
  assert.notEqual(g.state.turn, seat);
  assert.equal(g.state.hands[seat].length, 0);
  E.replaceWithBot(g, g.state.turn, 'Бот');
  assert.ok(g.players[g.state.turn].bot);
});

test('боты всех уровней доигрывают партию до 1000 без ошибок', () => {
  for (let n = 2; n <= 8; n += 3) {
    const g = E.newGame(Array.from({ length: n }, (_, i) => ({ id: 'b' + i, name: 'B' + i, bot: true, level: (i % 5) + 1 })));
    let steps = 0;
    while (!g.finished && steps < 200000) {
      if (!g.state || g.state.roundOver) { E.startRound(g); continue; }
      botStep(g, g.state.turn);
      steps++;
    }
    assert.ok(g.finished, `партия на ${n} не завершилась`);
    assert.ok(g.winners.length >= 1);
  }
});

test('бот находит комбинации', () => {
  const m = bestMelds([c('S', 5), c('S', 6), c('S', 7), c('H', 9), c('D', 9), c('C', 9), c('H', 2)]);
  assert.equal(m.melds.length, 2);
  assert.equal(m.rest.length, 1);
  // перекрытие сета и последовательности: 7♠ нужен и там, и там — выбирается лучший вариант
  const o = bestMelds([c('S', 5), c('S', 6), c('S', 7), c('H', 7), c('D', 7), c('S', 8)]);
  assert.equal(o.rest.length, 2);
  const j = bestMelds([c('S', 5), J(0), c('S', 7), c('H', 2)]);
  assert.equal(j.melds[0].jokers, 1);
});

test('достижения: реестр и прогон партии ботов с учётной записью', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  process.env.DATA_DIR = (await import('node:fs')).mkdtempSync(path.join(os.tmpdir(), '1000play-test-'));
  const { ACHIEVEMENTS, processEvents } = await import('../server/achievements.js');
  const { users, unlocks, stats } = await import('../server/db.js');
  assert.equal(ACHIEVEMENTS.length, 184);
  assert.equal(new Set(ACHIEVEMENTS.map(a => a.id)).size, 184);
  assert.equal(new Set(ACHIEVEMENTS.map(a => a.name)).size, 184);
  const u = users.create('Тестер', 'x');
  const g = E.newGame([{ id: 'u', name: 'U' }, { id: 'b', name: 'B', bot: true }]);
  while (!g.finished) {
    if (!g.state || g.state.roundOver) E.startRound(g);
    else botStep(g, g.state.turn);
    processEvents(g, E.drainEvents(g), seat => (seat === 0 ? u.id : null));
  }
  const s = stats.get(u.id);
  assert.equal(s.games, 1);
  assert.ok(s.rounds >= 1);
  assert.ok(unlocks.list(u.id).length > 0);
});

test('достижения 995: ровно 995 после раунда и проигрыш с 995', async () => {
  const { processEvents } = await import('../server/achievements.js');
  const { users, unlocks } = await import('../server/db.js');
  const u = users.create('Девятьсот', 'x');
  const g = E.newGame([{ id: 'u', name: 'U' }, { id: 'b', name: 'B', bot: true }], { rnd: () => 0 });
  E.startRound(g);
  g.players[0].total = 995 - 0; g.players[1].total = 900;
  // раунд без победителя: колода и мост пусты
  g.state.deck = []; g.state.bridge = [g.state.bridge[0]];
  g.state.turn = 0; g.state.phase = 'draw';
  g.state.hands[0] = []; // без штрафа
  E.drawDeck(g, 'u');
  processEvents(g, E.drainEvents(g), seat => (seat === 0 ? u.id : null));
  const ids = () => unlocks.list(u.id).map(x => x.id ?? x);
  assert.ok(JSON.stringify(ids()).includes('total_995'));
  // проигрыш с 995: соперник дошёл до 1000
  g.players[1].total = 1040; g.track[0] = { ...g.track[0] };
  g.finished = false; g.state.roundOver = true;
  g.events.push({ type: 'gameEnd', winners: [1] });
  processEvents(g, E.drainEvents(g), seat => (seat === 0 ? u.id : null));
  assert.ok(JSON.stringify(ids()).includes('lose_995'));
});

test('живые медали: переходят к тому, кто побил рекорд, прежний владелец получает уведомление', async () => {
  const { updateMedals, medalBoard, myMedals, notices } = await import('../server/medals.js');
  const { users, stats } = await import('../server/db.js');
  updateMedals();
  const a = users.create('МедальА', 'x'), b = users.create('МедальБ', 'x');
  stats.add(a.id, { games: 1, wins: 500 });
  updateMedals();
  const gold = () => medalBoard().find(n => n.id === 'wins').holders.find(h => h.place === 0);
  assert.equal(gold().login, 'МедальА');
  stats.add(b.id, { games: 1, wins: 500 });
  updateMedals();
  assert.equal(gold().login, 'МедальА', 'при равенстве медаль остаётся у прежнего владельца');
  stats.add(b.id, { wins: 1 });
  const out = updateMedals();
  assert.equal(gold().login, 'МедальБ');
  assert.ok(out.some(n => n.userId === a.id && n.kind === 'medal-lost'));
  assert.ok(myMedals(a.id).some(m => m.id === 'wins' && m.place === 1));
  const un = notices.unseen(a.id);
  assert.ok(un.length >= 2);
  notices.markSeen(a.id, un.at(-1).id);
  assert.equal(notices.unseen(a.id).length, 0);
  // рекорд раунда и серия считаются максимумом
  stats.add(a.id, { best_round: 250 }); stats.add(a.id, { best_round: 120 });
  stats.add(a.id, { win_streak: 1 }); stats.add(a.id, { win_streak: 1 }); stats.add(a.id, { win_streak: 0 });
  assert.equal(stats.get(a.id).best_round, 250);
  assert.equal(stats.get(a.id).best_streak, 2);
});

test('старая сохранённая партия получает новые поля учёта', () => {
  const g = E.newGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]);
  E.startRound(g);
  delete g.track[0].posStreak; delete g.state.track[1].deckDraws; delete g.state.turnInfo.bridgeCards;
  E.migrate(g);
  assert.equal(g.track[0].posStreak, 0);
  assert.equal(g.state.track[1].deckDraws, 0);
  assert.equal(g.state.turnInfo.bridgeCards, 0);
});

test('Telegram: подпись initData проверяется, подделка и просрочка отклоняются', async () => {
  const { verifyInitData, signInitData } = await import('../server/telegram.js');
  const token = '123456:TEST-token';
  const now = Date.now();
  const fields = { auth_date: String(Math.floor(now / 1000)), user: JSON.stringify({ id: 42, first_name: 'Ира', username: 'ira' }), query_id: 'AAA' };
  const data = signInitData(fields, token);
  assert.equal(verifyInitData(data, token, now).id, 42);
  assert.equal(verifyInitData(data, 'другой:токен', now), null);
  assert.equal(verifyInitData(data.replace('ira', 'hack'), token, now), null);
  assert.equal(verifyInitData(data, token, now + 2 * 86400e3), null);
  assert.equal(verifyInitData('', token, now), null);
});

test('боты не зацикливаются: каждая пара уровней закрывает раунды', () => {
  for (let a = 1; a <= 5; a++) for (let b = a; b <= 5; b++) {
    for (let t = 0; t < 6; t++) {
      const g = E.newGame([{ id: 'a', name: 'A', bot: true, level: a }, { id: 'b', name: 'B', bot: true, level: b }]);
      E.startRound(g);
      let steps = 0;
      while (!g.state.roundOver && steps < 20000) { botStep(g, g.state.turn); steps++; }
      assert.ok(g.state.roundOver, `раунд ур.${a} против ур.${b} не закончился за 20000 шагов`);
    }
  }
});

test('баннеры кабинета: 15 штук, выбор по доле побед', async () => {
  const { pickBanner, BANNERS } = await import('../public/js/banners.js');
  assert.equal(BANNERS.length, 15);
  assert.equal(new Set(BANNERS.map(b => b.id)).size, 15);
  assert.equal(pickBanner({ games: 0 }).id, 'no-games');
  assert.equal(pickBanner({ games: 3, wins: 3 }).id, 'few-games');
  assert.equal(pickBanner({ games: 10, wins: 10 }).id, 'perfect');
  assert.equal(pickBanner({ games: 10, wins: 5 }).id, 'half');
  assert.equal(pickBanner({ games: 20, wins: 1 }).id, 'r0');
  assert.equal(pickBanner({ games: 20, wins: 13 }).id, 'r60');
  assert.equal(pickBanner({ games: 20, wins: 19 }).id, 'r90');
  assert.equal(pickBanner({ games: 20, wins: 12, win_streak: 6 }).id, 'streak');
});

test('достижения на подстроенных раскладах', async () => {
  const { processEvents } = await import('../server/achievements.js');
  const { users, unlocks } = await import('../server/db.js');
  const has = (u, id) => unlocks.list(u.id).some(x => x.item === 'ach:' + id);
  const setup = name => {
    const u = users.create(name + Math.random().toString(36).slice(2, 6), 'x');
    const g = E.newGame([{ id: 'u', name: 'U' }, { id: 'b', name: 'B', bot: true }], { rnd: () => 0 });
    E.startRound(g);
    const run = () => processEvents(g, E.drainEvents(g), seat => (g.players[seat].id === 'u' ? u.id : null));
    return { u, g, run };
  };

  // Невидимая рука + кантраме: первый ход раунда, 13 карт, всё выложено, без добора.
  {
    const { u, g, run } = setup('рука');
    const seat = g.state.turn;
    g.players[seat].id = 'u'; g.players[1 - seat].id = 'b';
    g.state.hands[seat] = [c('S', 10), c('S', 11), c('S', 12), c('S', 13), c('S', 1), c('H', 1), c('D', 1), c('C', 1), c('C', 5)];
    E.meld(g, 'u', [{ type: 'seq', cards: ['0S10', '0S11', '0S12', '0S13', '0S1'] }, { type: 'set', cards: ['0H1', '0D1', '0C1'] }]);
    E.discard(g, 'u', '0C5');
    run();
    for (const id of ['invisible_hand', 'kantrame', 'first_close', 'royal_suit', 'first_open', 'open_100', 'round_200', 'quick_exit'])
      assert.ok(has(u, id), 'нет достижения ' + id);
    assert.ok(!has(u, 'contra'), 'контры — только с добором');
  }

  // Контры: свой первый ход с добором, закрытие; через туза; туз-самозванец; четыре туза.
  {
    const { u, g, run } = setup('контры');
    const first = g.state.turn;
    const me = 1 - first;
    g.players[me].id = 'u'; g.players[first].id = 'b';
    E.discard(g, 'b', g.state.hands[first][0].id);
    g.state.deck.push(c('C', 9, 1));
    g.state.hands[me] = [c('H', 13), c('H', 1), c('H', 2), c('S', 1, 1), c('D', 1, 1), J(0), c('C', 1, 1)];
    E.drawDeck(g, 'u');
    E.meld(g, 'u', [{ type: 'seq', cards: ['0H13', '0H1', '0H2'] }, { type: 'set', cards: ['1S1', '1D1', 'J0', '1C1'] }]);
    E.discard(g, 'u', '1C9');
    run();
    for (const id of ['contra', 'through_ace', 'fake_ace', 'four_aces', 'first_joker', 'kantrame'])
      assert.ok(has(u, id), 'нет достижения ' + id);
  }

  // Мост целиком, ловкость рук.
  {
    const { u, g, run } = setup('мост');
    const seat = g.state.turn;
    g.players[seat].id = 'u'; g.players[1 - seat].id = 'b';
    g.state.opened[seat] = true;
    g.state.melds.push({ id: 99, owner: 1 - seat, type: 'seq', slots: [{ card: c('D', 5, 1), as: 5, by: 1 - seat }, { card: J(3), as: 6, by: 1 - seat }, { card: c('D', 7, 1), as: 7, by: 1 - seat }] });
    E.discard(g, 'u', g.state.hands[seat][0].id);
    E.drawDeck(g, 'b');
    E.discard(g, 'b', g.state.hands[1 - seat][0].id);
    E.takeBridge(g, 'u', 0);
    g.state.hands[seat].push(c('D', 6, 1));
    E.swapJoker(g, 'u', 99, 'J3', '1D6');
    run();
    for (const id of ['bridge_engineer', 'first_bridge', 'sleight']) assert.ok(has(u, id), 'нет достижения ' + id);
  }
});

test('предохранитель: после 3 пересборок колоды раунд заканчивается без победителя', () => {
  const g = game2();
  let { seat, id } = cur(g);
  E.discard(g, id, g.state.hands[seat][0].id);
  g.state.deck = [];
  g.state.reshuffles = 3;
  g.state.bridge.push(c('S', 9, 1));
  ({ id } = cur(g));
  E.drawDeck(g, id);
  assert.ok(g.state.roundOver);
  assert.equal(g.state.roundResult.winner, null);
});

test('добор из моста и отмена действий в свой ход', () => {
  const g = game2();
  let { seat, id } = cur(g);
  E.discard(g, id, g.state.hands[seat][0].id);
  ({ seat, id } = cur(g));
  g.state.opened[seat] = true;
  g.state.bridge.push(c('S', 9, 1), c('H', 9, 1), c('D', 9, 1), c('C', 9, 1));
  const handBefore = g.state.hands[seat].length;
  const bridgeLen = g.state.bridge.length;   // 6 карт
  E.takeBridge(g, id, bridgeLen - 2);        // берём 2 верхние карты
  E.takeBridge(g, id, 1);                    // добор: ещё глубже (3 карты)
  assert.equal(g.state.hands[seat].length, handBefore + bridgeLen - 1);
  assert.ok(E.canUndo(g));
  E.undo(g, id);                             // отмена добора
  assert.equal(g.state.hands[seat].length, handBefore + 2);
  E.undo(g, id);                          // отмена первого взятия — снова фаза добора
  assert.equal(g.state.phase, 'draw');
  assert.equal(g.state.hands[seat].length, handBefore);
  assert.throws(() => E.undo(g, id), /нечего/);
  E.drawDeck(g, id);                      // колоду отменить нельзя
  assert.ok(!E.canUndo(g));
  assert.throws(() => E.takeBridge(g, id, 0), /уже взяли/, 'после колоды из моста не добирают');
  // выкладка отменяется вместе с событиями (достижения не засчитываются)
  g.state.hands[seat].push(c('S', 5, 1), c('S', 6, 1), c('S', 7, 1));
  E.drainEvents(g);
  E.meld(g, id, [{ type: 'seq', cards: ['1S5', '1S6', '1S7'] }]);
  assert.ok(g.events.length > 0);
  E.undo(g, id);
  assert.equal(g.events.length, 0);
  assert.equal(g.state.melds.length, 0);
  assert.ok(g.state.hands[seat].some(x => x.id === '1S5'));
});

test('партия, сохранённая старой версией, загружается и играется дальше', () => {
  const g = game2();
  const old = JSON.parse(JSON.stringify(g));
  delete old.state.undo; delete old.state.fromBridge; delete old.state.reshuffles;
  E.migrate(old);
  assert.equal(E.canUndo(old), false);
  assert.ok(E.view(old, 0).state);
  const { seat, id } = cur(old);
  E.discard(old, id, old.state.hands[seat][0].id);
  assert.equal(old.state.phase, 'draw');
});

test('сет с джокером: сначала карта добавляется, замена — только в полном сете', () => {
  const g = game2();
  const { seat, id } = cur(g);
  g.state.hands[seat] = [c('S', 6), c('H', 6), J(0), c('D', 6), c('C', 6), c('S', 9), c('H', 9)];
  g.state.opened[seat] = true; // уже открыт — выкладываем сет на 15 очков
  E.meld(g, id, [{ type: 'set', cards: ['0S6', '0H6', 'J0'] }]);
  const m = g.state.melds[0];
  assert.throws(() => E.swapJoker(g, id, m.id, 'J0', '0D6'), /есть место/);
  E.addToMeld(g, id, m.id, { high: ['0D6'] });          // 6-6-6-джокер
  assert.equal(m.slots.length, 4);
  E.swapJoker(g, id, m.id, 'J0', '0C6');                // четвёртая шестёрка забирает джокера
  assert.ok(g.state.hands[seat].some(x => x.id === 'J0'));
  assert.ok(m.slots.every(x => !x.card.joker));
});

test('полный сет из 4 настоящих карт закрывается, очки остаются', () => {
  const g = game2();
  const { seat, id } = cur(g);
  g.state.opened[seat] = true;
  g.state.hands[seat] = [c('S', 4), c('H', 4), c('D', 4), J(0), c('C', 4), c('S', 9), c('H', 9), c('C', 2)];
  E.meld(g, id, [{ type: 'set', cards: ['0S4', '0H4', '0D4', 'J0'] }]);
  const m = g.state.melds[0];
  assert.ok(!m.closed, '4-4-4-джокер ещё открыт');
  E.swapJoker(g, id, m.id, 'J0', '0C4');
  assert.ok(m.closed, '4-4-4-4 закрыт');
  assert.throws(() => E.addToMeld(g, id, m.id, { high: ['J0'] }), /закрыта/);
  assert.equal(E.view(g, seat).state.melds[0].closed, true);
  E.meld(g, id, [{ type: 'set', cards: ['0S9', '0H9', 'J0'] }]);
  E.discard(g, id, '0C2');
  assert.ok(g.state.roundOver);
  assert.equal(g.state.roundResult.scores[seat].table, 20 + 15, 'закрытый сет считается');
});

test('тестовая партия на странице правил совпадает с движком', async () => {
  const { STEPS, parseCard } = await import('../public/js/tutorial.js');
  // Каждая выкладка допустима и стоит столько, сколько написано.
  for (const s of STEPS) {
    for (const m of s.melds) {
      const cards = m.cards.map(parseCard);
      const nat = cards.filter(x => !x.joker);
      const type = nat.every(x => x.rank === nat[0].rank) ? 'set' : 'seq';
      const r = validateMeld(type, cards);
      assert.ok(r.ok, `${s.title}: ${m.cards} — ${r.error}`);
      assert.equal(r.value, m.value, `${s.title}: ${m.cards}`);
      cards.forEach((x, i) => { if (x.joker) assert.equal(r.slots[i].as, x.as, `${s.title}: джокер`); });
    }
  }
  // Подсчёт в конце раунда — через настоящий движок.
  const g = E.newGame([{ id: 'you', name: 'Вы' }, { id: 'b', name: 'Борис' }], { rnd: () => 0.5 });
  g.round = 1;
  E.startRound(g);
  const st = g.state;
  const you = g.players.findIndex(p => p.id === 'you');
  const boris = 1 - you;
  const k = code => ({ ...parseCard(code), id: '0' + code });
  const slots = (codes, byOf) => codes.map(code => { const c = k(code); return { card: c, as: c.rank, by: byOf(code) }; });
  st.melds = [
    { id: 1, owner: you, type: 'seq', slots: slots(['5H', '6H', '7H'], () => you) },
    { id: 2, owner: you, type: 'set', slots: slots(['8S', '8D', '8C'], () => you) },
    { id: 3, owner: you, type: 'seq', slots: slots(['AD', '2D', '3D'], c => (c === '2D' ? boris : you)) },
    { id: 4, owner: boris, type: 'set', closed: true, slots: slots(['KC', 'KH', 'KD', 'KS'], c => (c === 'KS' ? you : boris)) },
    { id: 5, owner: you, type: 'set', closed: true, slots: slots(['4S', '4H', '4C', '4D'], () => you) },
  ];
  st.opened = [true, true];
  st.onTable = [true, true];
  st.hands[you] = [k('7C')];
  st.hands[boris] = [{ id: 'J1', joker: true, color: 'red', suit: null, rank: 0 }, k('9D'), k('5C'), k('AH')];
  st.turn = you;
  st.phase = 'play';
  E.discard(g, 'you', '07C');
  const sc = g.state.roundResult.scores;
  const step = STEPS.find(s => s.score);
  assert.equal(sc[you].score, step.score[0].total, 'ваши очки');
  assert.equal(sc[boris].score, step.score[1].total, 'очки Бориса');
  assert.equal(g.state.roundResult.kantrame, false);
});

test('уровни: 30 разных званий, опыт растёт монотонно, 1000 партий ≈ высший уровень', async () => {
  const { TITLES, xpFor, levelOf, xpOf } = await import('../shared/levels.js');
  assert.equal(new Set(TITLES).size, 30);
  for (let L = 2; L <= 30; L++) assert.ok(xpFor(L) > xpFor(L - 1));
  assert.equal(levelOf(0).level, 1);
  assert.equal(levelOf(xpFor(10)).level, 10);
  const perGame = xpOf({ games: 1, wins: 0.4, round_wins: 2.5 });
  assert.ok(levelOf(perGame * 40).level >= 9 && levelOf(perGame * 40).level <= 11, 'уровень 10 — около 40 партий');
  assert.ok(levelOf(perGame * 1100).level >= 29);
});

test('календарь входа: серия по дням, сброс после пропуска, достижение на 7-й день, опыт в уровне', async () => {
  const { claim, calendar, DAY_XP } = await import('../server/daily.js');
  const { users, stats, unlocks } = await import('../server/db.js');
  const u = users.create('Календарь', 'x');
  const day = d => `2027-01-${String(d).padStart(2, '0')}`;
  let total = 0;
  for (let d = 1; d <= 7; d++) {
    const r = claim(u.id, day(d));
    assert.equal(r.streak, d);
    assert.equal(r.xp, DAY_XP[d - 1]);
    total += r.xp;
    assert.ok(claim(u.id, day(d)).already, 'второй раз за день нельзя');
  }
  assert.ok(unlocks.list(u.id).some(x => x.item === 'ach:login_7'));
  assert.equal(stats.get(u.id).bonus_xp, total);
  assert.equal(calendar(u.id, day(9)).streak, 1, 'пропуск дня — серия заново');
  assert.equal(calendar(u.id, day(8)).streak, 8);
  assert.equal(calendar(u.id, day(8)).xp, DAY_XP[0], 'восьмой день — новая неделя');
});

test('рекорды дня: только люди, держится максимум, побивший получает достижение, на следующий день — заново', async () => {
  const { updateRecords, records } = await import('../server/daily.js');
  const { users, unlocks } = await import('../server/db.js');
  const a = users.create('РекордА', 'x'), b = users.create('РекордБ', 'x');
  const ids = [a.id, b.id, null];
  const ev = (seat, count) => ({ type: 'bridge', seat, count });
  const day = '2027-02-01';
  updateRecords(null, [ev(0, 6), ev(2, 15)], s => ids[s], day);
  assert.equal(records(day).today.find(r => r.kind === 'bridge').value, 6, 'бот рекорд не ставит');
  const r = updateRecords(null, [ev(1, 9), ev(0, 9)], s => ids[s], day);
  assert.equal(r.beaten.length, 1, 'равенство рекорд не побивает');
  assert.equal(records(day).today.find(x => x.kind === 'bridge').login, 'РекордБ');
  assert.ok(unlocks.list(b.id).some(x => x.item === 'ach:day_record'));
  assert.equal(records('2027-02-02').today.find(x => x.kind === 'bridge').value, null);
  assert.equal(records('2027-02-02').yesterday.find(x => x.kind === 'bridge').value, 9);
});

test('режимы стола: партия до 500 заканчивается на 500, «Хаос» даёт модификатор каждому раунду и боты играют со всеми', () => {
  const g = E.newGame([{ id: 'a', name: 'A', bot: true, level: 4 }, { id: 'b', name: 'B', bot: true, level: 3 }], { target: 500, chaos: true });
  const mods = new Set();
  let steps = 0;
  while (!g.finished && steps++ < 300000) {
    if (!g.state || g.state.roundOver) { E.startRound(g); mods.add(g.state.mod); }
    else botStep(g, g.state.turn);
  }
  assert.ok(g.finished, 'партия до 500 закончилась');
  assert.ok(g.players.some(p => p.total >= 500) && g.players.every(p => p.total < 1000 + 600));
  assert.ok(mods.size >= 2 && [...mods].every(m => E.CHAOS.some(c => c.id === m)));
  // Мост закрыт — взять нельзя; высокий порог — открытие от 50.
  const h = E.newGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], { chaos: true });
  E.startRound(h);
  h.state.mod = 'nobridge'; h.state.opened[h.state.turn] = true; h.state.phase = 'draw';
  assert.throws(() => E.takeBridge(h, h.players[h.state.turn].id, 0), /мост закрыт/);
  h.state.mod = 'open50';
  assert.equal(E.openMin(h), 50);
  // Каждый модификатор: боты доигрывают раунд.
  for (const m of E.CHAOS) {
    const k = E.newGame([{ id: 'a', name: 'A', bot: true, level: 5 }, { id: 'b', name: 'B', bot: true, level: 2 }], { chaos: true });
    E.startRound(k); k.state.mod = m.id;
    let n = 0;
    while (!k.state.roundOver && n++ < 30000) botStep(k, k.state.turn);
    assert.ok(k.state.roundOver, `раунд с «${m.name}» закончился`);
  }
});

test('одиночная игра: лестница идёт 1→5 и сбрасывается после поражения, этапы кампании открываются по порядку', async () => {
  const { soloOf, soloResult, CAMPAIGN } = await import('../server/solo.js');
  const { users, unlocks } = await import('../server/db.js');
  const u = users.create('Одиночка', 'x');
  assert.equal(soloOf(u.id).ladder, 1);
  soloResult(u.id, { kind: 'ladder', level: 1 }, true);
  soloResult(u.id, { kind: 'ladder', level: 2 }, true);
  assert.equal(soloOf(u.id).ladder, 3);
  assert.equal(soloResult(u.id, { kind: 'ladder', level: 2 }, true).text, null, 'чужая ступень не считается');
  soloResult(u.id, { kind: 'ladder', level: 3 }, false);
  assert.equal(soloOf(u.id).ladder, 1);
  for (let l = 1; l <= 5; l++) soloResult(u.id, { kind: 'ladder', level: l }, true);
  assert.equal(soloOf(u.id).ladderWins, 1);
  assert.ok(unlocks.list(u.id).some(x => x.item === 'ach:ladder_top'));
  assert.equal(soloOf(u.id).campaign.filter(c => c.open).length, 1);
  for (let n = 1; n <= CAMPAIGN.length; n++) soloResult(u.id, { kind: 'campaign', stage: n }, true);
  assert.ok(soloOf(u.id).campaign.every(c => c.done));
  assert.ok(unlocks.list(u.id).some(x => x.item === 'ach:campaign_done'));
});

test('персонажи ботов: у каждого уровня есть персонажи, реплики есть на все события', async () => {
  const { PERSONAS, lineFor } = await import('../server/bot/personas.js');
  for (let l = 1; l <= 5; l++) assert.ok(PERSONAS.some(p => p.level === l), `уровень ${l}`);
  for (const p of PERSONAS) for (const ev of ['greet', 'open', 'bigBridge', 'swap', 'close', 'kantrame', 'rivalKantrame', 'win', 'lose']) assert.ok(lineFor(p, ev), `${p.name}: ${ev}`);
});

test('история: партия записывается каждому человеку с реплеем, личные встречи и итоги года считаются', async () => {
  const { saveGame, myGames, replayFor, headToHead, yearSummary, frame } = await import('../server/history.js');
  const { users } = await import('../server/db.js');
  const a = users.create('ИсторияА', 'x'), b = users.create('ИсторияБ', 'x');
  const g = E.newGame([{ id: 'u:a', name: 'ИсторияА' }, { id: 'u:b', name: 'ИсторияБ' }, { id: 'bot', name: 'Бот', bot: true, level: 3 }], { target: 500 });
  const room = { name: 'Проверка', game: g, replay: [] };
  let n = 0;
  while (!g.finished && n++ < 200000) {
    if (!g.state || g.state.roundOver) E.startRound(g);
    else botStep(g, g.state.turn);
    if (room.replay.length < 500) room.replay.push(frame(g));
  }
  const id = saveGame(room, s => [a.id, b.id, null][s]);
  assert.ok(id > 0);
  assert.equal(myGames(a.id).length, 1);
  assert.equal(replayFor(a.id, id).frames.length, room.replay.length);
  const stranger = users.create('Чужой', 'x');
  assert.equal(replayFor(stranger.id, id), null, 'чужой реплей не виден');
  const h = headToHead(a.id);
  assert.equal(h.length, 1, 'бот в личные встречи не входит');
  assert.equal(h[0].games, 1);
  const y = yearSummary(a.id, new Date().getFullYear());
  assert.equal(y.games, 1);
  assert.equal(y.favorite.login, 'ИсторияБ');
});

test('соревнования: Эло растёт у победителя, бот не меняется, лиги; сезон; клуб; кубок на 4 доходит до чемпиона', async () => {
  const C = await import('../server/compete.js');
  const { users, unlocks } = await import('../server/db.js');
  const [a, b, c, d] = ['ЭлоА', 'ЭлоБ', 'ЭлоВ', 'ЭлоГ'].map(n => users.create(n, 'x'));
  const r = C.rateGame([{ userId: a.id, total: 1000 }, { userId: b.id, total: 600 }, { userId: null, level: 3, total: 700 }]);
  const ra = r.find(x => x.userId === a.id), rb = r.find(x => x.userId === b.id);
  assert.ok(ra.after > 1200 && rb.after < 1200, 'победитель вверх, проигравший вниз');
  assert.equal(C.leagueOf(1750).id, 'diamond');
  assert.equal(C.leagueOf(1000).id, 'bronze');
  // сезон
  const s1 = C.seasonGame(a.id, true, 1, '2027-03');
  assert.equal(s1.points, 4);
  for (let i = 0; i < 30; i++) C.seasonGame(a.id, true, 0, '2027-03');
  assert.equal(C.seasonOf(a.id, '2027-03').level, 9);
  // клуб
  const club = C.createClub(a.id, 'Благие');
  assert.ok(club.code.length === 8);
  assert.throws(() => C.createClub(a.id, 'Второй'), /уже в клубе/);
  C.joinClub(b.id, club.code.toLowerCase());
  assert.equal(C.clubOf(a.id).members.length, 2);
  C.leaveClub(b.id);
  assert.equal(C.clubOf(b.id), null);
  // кубок
  const cup = C.createCup(a.id, { name: 'Кубок теста', size: 4 });
  for (const u of [b, c, d]) C.joinCup(u.id, cup.id);
  let view = C.cupsFor(a.id).find(x => x.id === cup.id);
  assert.equal(view.status, 'running');
  for (const m of view.rounds[0]) C.cupResult({ cupId: cup.id, round: 0, index: view.rounds[0].indexOf(m) }, m.a);
  view = C.cupsFor(a.id).find(x => x.id === cup.id);
  const fin = view.rounds[1][0];
  C.cupResult({ cupId: cup.id, round: 1, index: 0 }, fin.b);
  view = C.cupsFor(a.id).find(x => x.id === cup.id);
  assert.equal(view.status, 'done');
  assert.ok(unlocks.list(fin.b).some(x => x.item === 'ach:cup_winner'));
});

test('зрители: шансы в сумме 100 %, ставку игрок не делает, выигрыш по коэффициенту, отмена возвращает фишки', async () => {
  const W = await import('../server/watch.js');
  const { users } = await import('../server/db.js');
  const fan = users.create('Зритель', 'x');
  const g = E.newGame([{ id: 'u:999', name: 'Игрок' }, { id: 'b', name: 'Бот', bot: true, level: 3 }]);
  E.startRound(g);
  const ch = W.chances(g);
  assert.ok(Math.abs(ch[0] + ch[1] - 1) < 0.01);
  const room = { game: g, bets: [] };
  assert.throws(() => W.placeBet(room, { id: 999, login: 'Игрок' }, 0, 50), /свою партию/);
  const before = W.chipsOf(fan.id);
  const { bet } = W.placeBet(room, fan, 1, 100);
  assert.equal(W.chipsOf(fan.id), before - 100);
  assert.throws(() => W.placeBet(room, fan, 0, 10), /уже поставили/);
  g.finished = true; g.winners = [1];
  const res = W.settleBets(room);
  assert.ok(res[0].won);
  assert.equal(W.chipsOf(fan.id), before - 100 + Math.round(100 * bet.odds));
  const room2 = { game: { ...g, finished: false, players: g.players, state: g.state, target: 1000 }, bets: [] };
  W.placeBet(room2, fan, 0, 50);
  const mid = W.chipsOf(fan.id);
  W.refundBets(room2);
  assert.equal(W.chipsOf(fan.id), mid + 50);
  assert.equal(W.reactionFor(fan.id, 'crown'), null, 'закрытая реакция');
  assert.ok(W.reactionFor(fan.id, 'like'));
});

test('коллекции: золотые карты падают, маршрут открывает региональные рубашки, талисман растёт, задача дня отвечается один раз, праздники по датам', async () => {
  const K = await import('../server/collect.js');
  const M0 = await import('../shared/mascot.js');
  const { users, stats, unlocks } = await import('../server/db.js');
  const u = users.create('Коллекционер', 'x');
  const g1 = K.albumTake(u.id, { suit: 'H', rank: 13 });
  assert.ok(g1.isNew && g1.key === 'H13');
  const g2 = K.albumTake(u.id, { suit: 'H', rank: 13 });
  assert.ok(!g2.isNew, 'повтор не добавляется');
  assert.deepEqual(K.albumOf(u.id), { H13: 1 });
  assert.ok(K.albumTake(u.id, { joker: true, color: 'red' }).isNew);
  stats.add(u.id, { games: 9 });
  const tr = K.travelCheck(u.id);
  assert.ok(tr.notes.length === 3 && unlocks.list(u.id).some(x => x.item === 'region:GE'), 'Москва, Минск, Тбилиси');
  users.saveSettings(u.id, { mascot: 'fox' });
  const fresh = users.byId(u.id);
  assert.equal(K.mascotOf(fresh).points, 90, 'прежний прогресс (9 партий) переносится первому талисману');
  const m = K.mascotGain(users.byId(u.id), 30);
  const mo = K.mascotOf(users.byId(u.id));
  assert.equal(mo.level, 5, '120 очков талисмана — 5-й уровень');
  assert.equal(m.notes.length, 1, 'подрос');
  K.chooseMascot(users.byId(u.id), 'bear'); // любого зверя — в любой момент
  K.mascotGain(users.byId(u.id), M0.pointsFor(K.UNLOCK_LEVEL));
  const legend = K.mascotGain(users.byId(u.id), M0.pointsFor(M0.MAX_LEVEL));
  assert.ok(legend.notes.some(t => /рубашка/.test(t)) && unlocks.list(u.id).some(x => x.item === 'mascotback:fox'), 'легенда открывает рубашку своего зверя');
  users.saveSettings(u.id, { mascot: 'bear' });
  K.mascotGain(users.byId(u.id), 30);
  const all = K.mascotsOf(users.byId(u.id));
  assert.equal(all.list.find(x => x.id === 'bear').points, 30, 'очки только тому, кто за столом');
  assert.ok(all.list.find(x => x.id === 'fox').level >= 10 && all.list.filter(x => x.owned).length === 2);
  const M = await import('../shared/mascot.js');
  for (let L = 2; L <= M.MAX_LEVEL; L++) assert.ok(M.pointsFor(L) - M.pointsFor(L - 1) >= M.pointsFor(L - 1) - M.pointsFor(Math.max(1, L - 2)), 'шаг не убывает');
  assert.equal(M.tierOf(30).id, 'diamond');
  assert.ok(new Set(Array.from({ length: 30 }, (_, i) => `${M.stageOf(i + 1).id}:${M.tierOf(i + 1).id}:${M.starsOf(i + 1)}`)).size === 30, 'все 30 уровней выглядят по-разному');
  const p = K.puzzleView(u.id, '2026-12-21');
  assert.ok(p.hand.length >= 5 && !p.answered && !('best' in p), 'ответ скрыт до решения');
  const wrong = p.hand.map(c => c.id).find(id => !K.puzzleFor('2026-12-21').best.includes(id));
  const r = K.answerPuzzle(u.id, wrong, '2026-12-21');
  assert.equal(r.answered.correct, false);
  assert.equal(K.answerPuzzle(u.id, K.puzzleFor('2026-12-21').best[0], '2026-12-21').answered.correct, false, 'второй ответ не принимается');
  assert.equal(K.eventToday(new Date('2027-01-03T12:00:00Z')).id, 'newyear');
  assert.equal(K.eventToday(new Date('2027-03-08T12:00:00Z')).id, 'march8');
  assert.equal(K.eventToday(new Date('2027-06-15T12:00:00Z')), null);
});

test('золотые карты: игроков − 1 в колоде, не на руках и не на мосту; сверху — золотая рубашка; взятие из колоды', () => {
  const g = E.newGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], { rnd: Math.random });
  E.startRound(g);
  const st = g.state;
  assert.equal(st.gold.length, 1, 'золотых: игроков − 1');
  const deckIds = new Set(st.deck.map(c => c.id));
  assert.ok(st.gold.every(id => deckIds.has(id)), 'только в колоде');
  assert.ok(!st.hands.flat().some(c => st.gold.includes(c.id)) && !st.bridge.some(c => st.gold.includes(c.id)));
  // Кладём золотую наверх колоды и даём следующему игроку её взять.
  const gi = st.deck.findIndex(c => c.id === st.gold[0]);
  st.deck.push(st.deck.splice(gi, 1)[0]);
  const v = E.view(g, 0);
  assert.equal(v.state.deckTopGold, true);
  st.turn = 1 - st.turn; st.phase = 'draw'; st.turnInfo = { ...st.turnInfo, drew: null };
  const id = g.players[st.turn].id;
  E.drawDeck(g, id);
  assert.equal(st.gold.length, 0);
  assert.equal(st.goldTaken.length, 1);
  assert.ok(g.events.some(e => e.type === 'goldDraw'));
});

test('домашние правила: действуют всю партию, конфликтующие отбрасываются', () => {
  assert.deepEqual(E.cleanHouse(['nobridge', 'freebridge', 'double', 'xxx', 'open50']), ['nobridge', 'open50']);
  const g = E.newGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], { house: ['open50', 'nobridge'] });
  E.startRound(g);
  assert.equal(E.openMin(g), 50);
  assert.equal(E.canBridge(g, 0), false);
  assert.equal(E.view(g, 0).house.length, 2);
});

test('командная игра 2×2: партнёры через место, победа команды по сумме', () => {
  assert.throws(() => E.newGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], { teams: true }), /ровно 4/);
  const g = E.newGame(['a', 'b', 'c', 'd'].map(id => ({ id, name: id })), { teams: true, target: 500 });
  assert.deepEqual(g.teams, [[0, 2], [1, 3]]);
  E.startRound(g);
  g.players[0].total = 400; g.players[2].total = 380; g.players[1].total = 499; g.players[3].total = 0;
  assert.equal(E.teamTarget(g), 750);
  assert.equal(E.teamTotal(g, 0), 780);
  const v = E.view(g, 0);
  assert.equal(v.teams[0].total, 780);
});

test('коллекция фигур: повтор не добавляется, новые выпадают чаще', async () => {
  const K = await import('../server/collect.js');
  const { users } = await import('../server/db.js');
  const u = users.create('Фигурист', 'x');
  const a = K.figureDrop(u.id, 'mine', () => 0);
  assert.ok(a.isNew && a.count === 1);
  const b = K.figureDrop(u.id, 'mine', () => 0.99);
  assert.ok(b.isNew === false || b.count === 2);
  assert.ok(K.figuresOf(u.id).mine.length >= 1);
});

test('подснять колоду: верхние n карт уходят под низ перед сдачей, это видно в логе', () => {
  const lcg = seed => () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const mk = () => E.newGame([{ id: 'a', name: 'Аня' }, { id: 'b', name: 'Боря' }], {});
  const plain = mk(); E.startRound(plain, lcg(7));
  const cut = mk(); E.startRound(cut, lcg(7), { cut: 5, cutBy: 1 });
  assert.equal(cut.lastCut.n, 5);
  assert.equal(cut.lastCut.seat, 1);
  assert.ok(cut.state.log[0].includes('подснял') && cut.state.log[0].includes('Боря'), cut.state.log[0]);
  const ids = g => [...g.state.hands.flat(), ...g.state.bridge, ...g.state.deck].map(c => c.id).sort().join();
  assert.equal(ids(cut), ids(plain), 'те же 108 карт');
  assert.notEqual(cut.state.hands.flat().map(c => c.id).join(), plain.state.hands.flat().map(c => c.id).join(), 'раздача другая');
  const none = mk(); E.startRound(none);
  assert.equal(none.lastCut, null);
  // Без заданного генератора тасование криптографическое: две колоды почти наверняка разные.
  assert.notEqual(E.shuffle(E.makeDeck()).map(c => c.id).join(), E.shuffle(E.makeDeck()).map(c => c.id).join());
});
