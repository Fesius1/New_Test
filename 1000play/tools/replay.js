// Запись одного раунда ботов ход за ходом: рука до хода и что бот сделал.
//   node tools/replay.js [seed] [уровни через запятую]
import * as E from '../server/engine.js';
import { botStep } from '../server/bot/index.js';
import { cardLabel } from '../shared/rules.js';

function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const NAMES = { 1: 'Новичок', 2: 'Любитель', 3: 'Опытный', 4: 'Мастер', 5: 'Гроссмейстер' };
const seed = Number(process.argv[2]) || 7;
const levels = (process.argv[3] || '5,4').split(',').map(Number);
const deck = mulberry32(seed);
const g = E.newGame(levels.map((l, i) => ({ id: 'p' + i, name: `${NAMES[l]}`, bot: true, level: l })), { rnd: deck });
E.startRound(g, deck);
const hand = i => g.state.hands[i].map(cardLabel).join(' ');
let logAt = g.state.log.length;
console.log(g.state.log[0], '\nМост:', g.state.bridge.map(cardLabel).join(' '), '\n');
let turn = 0;
while (!g.state.roundOver && turn < 400) {
  const s = g.state.turn;
  const phase = g.state.phase;
  if (phase === 'draw' || turn === 0) {
    console.log(`— Ход ${++turn}: ${g.players[s].name}${g.state.opened[s] ? ' (открыт)' : ''}`);
    console.log(`  рука: ${hand(s)}`);
    console.log(`  мост: ${g.state.bridge.map(cardLabel).join(' ') || '—'}`);
  }
  botStep(g, s, Math.random, deck);
  for (const line of g.state.log.slice(logAt)) console.log('  → ' + line);
  logAt = g.state.log.length;
}
const r = g.state.roundResult;
console.log('\nИтог раунда:', r.scores.map(x => `${g.players[x.seat].name}: стол ${x.table}, рука −${x.hand}, бонус ${x.bonus}, итого ${x.score}`).join(' | '));
for (const m of g.state.melds) console.log(`  выкладка ${g.players[m.owner].name}: ${m.slots.map(x => x.card.joker ? `Дж(${x.as})` : cardLabel(x.card)).join(' ')}`);
