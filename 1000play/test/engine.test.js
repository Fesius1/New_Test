'use strict';
const test = require('node:test');
const assert = require('node:assert');
const E = require('../server/engine');

const c = (s, r, d = 0) => ({ id: `${d}${s}${r}`, suit: s, rank: r, joker: false });
const J = n => ({ id: `J${n}`, suit: null, rank: 0, joker: true });

test('колода: 2×52 + джокеры', () => {
  assert.equal(E.makeDeck(4).length, 108);
  assert.equal(new Set(E.makeDeck(4).map(x => x.id)).size, 108);
});

test('сеты', () => {
  assert.equal(E.analyzeMeld([c('S', 7), c('H', 7), c('D', 7)]).value, 15);
  assert.equal(E.analyzeMeld([c('S', 1), c('H', 1), c('D', 1), c('C', 1)]).value, 100);
  assert.equal(E.analyzeMeld([c('S', 1), c('H', 1), J(0)]).value, 75, 'джокер в сете тузов = 25');
  assert.ok(!E.analyzeMeld([c('S', 7), c('S', 7, 1), c('D', 7)]).ok, 'повтор масти');
  assert.ok(!E.analyzeMeld([c('S', 7), c('H', 7), c('D', 7), c('C', 7), J(0)]).ok, '5 карт');
  assert.ok(!E.analyzeMeld([c('S', 7), c('H', 7)]).ok, '2 карты');
});

test('последовательности и переход через туза', () => {
  assert.equal(E.analyzeMeld([c('H', 5), c('H', 6), c('H', 7)]).value, 15);
  assert.ok(E.analyzeMeld([c('H', 13), c('H', 1), c('H', 2)]).ok, 'K-A-2');
  assert.ok(E.analyzeMeld([c('H', 1), c('H', 2), c('H', 3)]).ok, 'A-2-3');
  assert.ok(E.analyzeMeld([c('H', 12), c('H', 13), c('H', 1)]).ok, 'Q-K-A');
  assert.equal(E.analyzeMeld([c('H', 12), c('H', 13), c('H', 1)]).value, 30);
  assert.ok(!E.analyzeMeld([c('H', 5), c('H', 6), c('S', 7)]).ok, 'разные масти');
  assert.ok(!E.analyzeMeld([c('H', 5), c('H', 7), c('H', 9)]).ok, 'дыры');
  const m = E.analyzeMeld([c('H', 5), J(0), c('H', 7)]);
  assert.ok(m.ok);
  assert.deepEqual(m.slots.map(s => s.as), [5, 6, 7]);
  assert.ok(E.analyzeMeld([c('H', 5), J(0), J(1), c('H', 8)]).ok);
  assert.ok(!E.analyzeMeld([c('H', 5), J(0), J(1), J(2)]).ok, '3 джокера');
  assert.equal(E.analyzeMeld([c('H', 9), c('H', 10), J(0)]).value, 25, 'джокер как J = 10');
});

function setupGame() {
  const g = E.newGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], { rnd: () => 0 });
  E.startRound(g, Math.random);
  return g;
}

test('раздача: 12 / 13, мост из одной карты, первый ход без добора', () => {
  const g = setupGame();
  const st = g.state;
  const first = (g.dealer + 1) % 2;
  assert.equal(st.hands[first].length, 13);
  assert.equal(st.hands[g.dealer].length, 12);
  assert.equal(st.bridge.length, 1);
  assert.equal(st.turn, first);
  assert.equal(st.phase, 'play');
  assert.throws(() => E.drawDeck(g, g.players[first].id), /уже взяли/);
});

test('ход: сброс, добор, взятие моста', () => {
  const g = setupGame();
  const p0 = g.players[g.state.turn].id;
  E.discard(g, p0, g.state.hands[g.state.turn][0].id);
  assert.equal(g.state.bridge.length, 2);
  const seat = g.state.turn;
  const p1 = g.players[seat].id;
  assert.throws(() => E.discard(g, p1, g.state.hands[seat][0].id), /Сначала/);
  const before = g.state.hands[seat].length;
  E.takeBridge(g, p1, 0);
  assert.equal(g.state.hands[seat].length, before + 2);
  assert.equal(g.state.bridge.length, 0);
});

test('открытие требует 30 очков, сервер отклоняет чужие карты', () => {
  const g = setupGame();
  const seat = g.state.turn;
  const pid = g.players[seat].id;
  g.state.hands[seat] = [c('S', 2), c('H', 2), c('D', 2), c('S', 10), c('H', 10), c('D', 10), c('C', 5), c('C', 9)];
  assert.throws(() => E.meld(g, pid, [['0S2', '0H2', '0D2']]), /30/);
  assert.throws(() => E.meld(g, pid, [['0S2', '0H2', 'XXX']]), /нет у вас/);
  assert.throws(() => E.addToMeld(g, pid, 1, ['0C5']), /после открытия/);
  E.meld(g, pid, [['0S2', '0H2', '0D2'], ['0S10', '0H10', '0D10']]);
  assert.equal(g.state.melds.length, 2);
  assert.ok(g.state.opened[seat]);
  assert.throws(() => E.addToMeld(g, pid, 1, ['0C5']), /последовател|сет/i);
  assert.throws(() => E.meld(g, pid, [['0C5']]), /3 карты/);
});

test('нельзя выложить все карты — нужен сброс; конец раунда и подсчёт', () => {
  const g = setupGame();
  const seat = g.state.turn;
  const other = 1 - seat;
  const pid = g.players[seat].id;
  g.state.hands[seat] = [c('S', 10), c('H', 10), c('D', 10), c('C', 10), c('C', 5)];
  g.state.hands[other] = [J(0), c('S', 1)];
  assert.throws(() => E.meld(g, pid, [['0S10', '0H10', '0D10', '0C10', '0C5']]), /./);
  E.meld(g, pid, [['0S10', '0H10', '0D10', '0C10']]);
  E.discard(g, pid, '0C5');
  assert.ok(g.state.roundOver);
  assert.equal(g.state.roundResult.winner, seat);
  assert.equal(g.players[seat].total, 40);
  assert.equal(g.players[other].total, -40);
});

test('дополнение чужой последовательности после открытия', () => {
  const g = setupGame();
  const seat = g.state.turn;
  const pid = g.players[seat].id;
  g.state.hands[seat] = [c('S', 10), c('S', 11), c('S', 12), c('S', 13), c('S', 1), c('C', 5)];
  E.meld(g, pid, [['0S10', '0S11', '0S12']]);
  E.addToMeld(g, pid, 1, ['0S13', '0S1']);
  assert.deepEqual(g.state.melds[0].slots.map(s => s.as), [10, 11, 12, 13, 1]);
});

test('колода кончилась — мост становится колодой', () => {
  const g = setupGame();
  const p0 = g.players[g.state.turn].id;
  E.discard(g, p0, g.state.hands[g.state.turn][0].id);
  g.state.deck = [];
  const p1 = g.players[g.state.turn].id;
  E.drawDeck(g, p1);
  assert.equal(g.state.bridge.length, 0);
  assert.equal(g.state.deck.length, 1);
});
