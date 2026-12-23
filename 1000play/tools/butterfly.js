// 1) Очки за раунд по уровням: минимум, среднее, максимум, разброс (вдвоём и вчетвером).
// 2) Эффект бабочки: та же раздача, одно изменённое решение (на k-м ходу игрок сбрасывает другую карту) —
//    как часто меняется победитель раунда и насколько сдвигаются очки.
//   node tools/butterfly.js [раздач]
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

/** Раунд; perturb = { seat, turn } — на этом ходу место seat сбрасывает другую (случайную) карту. */
function round(levels, seed, perturb) {
  const deck = mulberry32(seed);
  const bots = mulberry32(seed ^ 0x9e3779b9);
  const alt = mulberry32(seed ^ 0x51ed270b);
  const g = E.newGame(levels.map((level, i) => ({ id: 'p' + i, name: 'P' + i, bot: true, level })), { rnd: deck });
  g.round = 1;
  g.dealer = levels.length - 2 < 0 ? 0 : levels.length - 2;
  E.startRound(g, deck);
  const turns = levels.map(() => 0);
  let changed = false;
  for (let k = 0; !g.state.roundOver && k < 6000; k++) {
    const seat = g.state.turn;
    const playing = g.state.phase === 'play';
    botStep(g, seat, bots, deck);
    if (playing) {
      turns[seat]++;
      const st = g.state;
      if (perturb && !changed && seat === perturb.seat && turns[seat] === perturb.turn && !st.roundOver) {
        // Подменяем сброшенную карту другой картой из руки: «игрок решил сбросить иначе».
        const hand = st.hands[seat];
        const options = hand.filter(c => !c.joker);
        if (options.length) {
          const other = options[Math.floor(alt() * options.length)];
          const discarded = st.bridge.pop();
          hand.splice(hand.indexOf(other), 1, discarded);
          st.bridge.push(other);
          changed = true;
        }
      }
    }
  }
  const r = g.state.roundResult;
  return r ? { scores: r.scores.map(s => s.score), winner: r.winner, changed } : null;
}

const deals = Number(process.argv[2]) || 400;

function stats(arr) {
  const sorted = [...arr].sort((a, b) => a - b);
  const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
  const sd = Math.sqrt(arr.reduce((a, b) => a + (b - mean) ** 2, 0) / arr.length);
  const q = p => sorted[Math.floor(p * (sorted.length - 1))];
  return { min: sorted[0], p10: q(0.1), mean, median: q(0.5), p90: q(0.9), max: sorted.at(-1), sd };
}
const row = (name, s) => `  ${name.padEnd(28)} мин ${String(s.min).padStart(5)} | 10% ${String(s.p10).padStart(5)} | медиана ${String(s.median).padStart(4)} | среднее ${s.mean.toFixed(0).padStart(4)} | 90% ${String(s.p90).padStart(4)} | макс ${String(s.max).padStart(4)} | разброс ±${s.sd.toFixed(0)}`;

for (const n of [2, 4]) {
  console.log(`\n=== Очки за раунд, ${n} игрока (все места одного уровня, ${deals} раздач) ===`);
  for (const level of [1, 2, 3, 4, 5]) {
    const all = [];
    const win = [];
    for (let d = 0; d < deals; d++) {
      const r = round(Array(n).fill(level), 1 + d * 7919);
      if (!r) continue;
      all.push(...r.scores);
      if (r.winner != null) win.push(r.scores[r.winner]);
    }
    console.log(row(`ур.${level} все игроки`, stats(all)));
    console.log(row(`ур.${level} закрывший раунд`, stats(win)));
  }
}

for (const n of [2, 4]) {
  console.log(`\n=== Эффект бабочки, ${n} игрока, Гроссмейстеры, ${deals} раздач ===`);
  for (const turn of [1, 3, 6]) {
    let flips = 0;
    let count = 0;
    const deltaOwn = [];
    const deltaAll = [];
    for (let d = 0; d < deals; d++) {
      const seed = 1 + d * 7919;
      const base = round(Array(n).fill(5), seed);
      const alt = round(Array(n).fill(5), seed, { seat: 0, turn });
      if (!base || !alt || !alt.changed) continue;
      count++;
      if (base.winner !== alt.winner) flips++;
      deltaOwn.push(Math.abs(base.scores[0] - alt.scores[0]));
      for (let i = 0; i < n; i++) deltaAll.push(Math.abs(base.scores[i] - alt.scores[i]));
    }
    const m = a => a.reduce((x, y) => x + y, 0) / a.length;
    console.log(`  другой сброс на ${turn}-м ходу: победитель раунда сменился в ${(100 * flips / count).toFixed(1)} % раздач; ` +
      `очки изменившего решение — в среднем на ${m(deltaOwn).toFixed(0)}, у всех игроков — на ${m(deltaAll).toFixed(0)} (раздач с изменением: ${count})`);
  }
}
