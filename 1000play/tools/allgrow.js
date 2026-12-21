// Как часто раунд заканчивается так, что очки растут у всех: все открылись, все в плюсе, у всех +100 и больше.
//   node tools/allgrow.js [раздач]
import * as E from '../server/engine.js';
import { botStep } from '../server/bot/index.js';

function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const deals = Number(process.argv[2]) || 1000;
const pct = (a, n) => `${(100 * a / n).toFixed(1)} %`.padStart(7);

for (const n of [2, 3, 4]) {
  for (const level of [3, 4, 5]) {
    let rounds = 0, allOpened = 0, allPlus = 0, all50 = 0, all100 = 0, closedAll100 = 0;
    for (let d = 0; d < deals; d++) {
      const deck = mulberry32(31 + d * 7919);
      const bots = mulberry32(77 + d * 131);
      const g = E.newGame(Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: 'P' + i, bot: true, level })), { rnd: deck });
      g.round = 1; // обычный раунд (в самом первом раунде без выкладок минуса нет — его не берём)
      g.dealer = n - 2 < 0 ? 0 : n - 2;
      E.startRound(g, deck);
      for (let s = 0; !g.state.roundOver && s < 8000; s++) botStep(g, g.state.turn, bots, deck);
      const r = g.state.roundResult;
      if (!r) continue;
      rounds++;
      const opened = g.state.opened.every(Boolean);
      const sc = r.scores.map(x => x.score);
      if (opened) allOpened++;
      if (sc.every(x => x > 0)) allPlus++;
      if (sc.every(x => x >= 50)) all50++;
      if (sc.every(x => x >= 100)) { all100++; if (r.winner != null) closedAll100++; }
    }
    console.log(`${n} игрока, все ур.${level}: все открылись ${pct(allOpened, rounds)} | все в плюсе ${pct(allPlus, rounds)} | у всех +50 ${pct(all50, rounds)} | у всех +100 ${pct(all100, rounds)}  (${rounds} раундов)`);
  }
}
