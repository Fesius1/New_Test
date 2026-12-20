// Арена ботов: проверка силы уровней и самообучение весов Гроссмейстера.
//   node tools/arena.js ladder [раздач]        — таблица «уровень против уровня»
//   node tools/arena.js train  [итераций] [раздач] — подбор весов уровня 5, результат в server/bot/weights.json
// Каждая раздача играется дважды с обменом мест (одинаковые карты) — так случайность расклада сокращается.
import fs from 'node:fs';
import * as E from '../server/engine.js';
import { botStep, BASE_WEIGHTS, setTrainedWeights, trainedWeights } from '../server/bot/index.js';

function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Один раунд; levels — уровни по местам. Возвращает очки раунда по местам. */
export function playRound(levels, seed) {
  const rnd = mulberry32(seed);
  const g = E.newGame(levels.map((level, i) => ({ id: 'p' + i, name: 'P' + i, bot: true, level })), { rnd });
  g.dealer = levels.length - 1;
  g.round = 1; // не первый раунд: штрафы считаются полностью
  E.startRound(g, rnd);
  g.dealer = levels.length - 1;
  let guard = 0;
  while (!g.state.roundOver && guard++ < 5000) botStep(g, g.state.turn, rnd);
  return g.state.roundResult ? g.state.roundResult.scores.map(s => s.score) : levels.map(() => 0);
}

/** Средняя разница очков A − B за раунд (1 на 1, по deals раздач × 2 рассадки). */
export function duel(a, b, deals, seed0 = 1) {
  let diff = 0;
  let winsA = 0;
  for (let d = 0; d < deals; d++) {
    const s = seed0 + d * 7919;
    const r1 = playRound([a, b], s);
    const r2 = playRound([b, a], s);
    diff += (r1[0] - r1[1]) + (r2[1] - r2[0]);
    winsA += (r1[0] > r1[1]) + (r2[1] > r2[0]);
  }
  return { diff: diff / (2 * deals), winRate: winsA / (2 * deals) };
}

function ladder(deals) {
  const levels = [1, 2, 3, 4, 5];
  console.log(`Средняя разница очков за раунд (строка против столбца), ${deals}×2 раздач:\n`);
  console.log('      ' + levels.map(l => `  ур.${l}`).join(''));
  for (const a of levels) {
    const row = levels.map(b => (a === b ? '     —' : duel(a, b, deals).diff.toFixed(1).padStart(6)));
    console.log(`ур.${a} ` + row.join(''));
  }
  // Стол на четверых: 2, 3, 4, 5.
  const sums = [0, 0, 0, 0];
  for (let d = 0; d < deals; d++) {
    const lv = [2, 3, 4, 5];
    for (let shift = 0; shift < 4; shift++) {
      const order = lv.map((_, i) => lv[(i + shift) % 4]);
      const sc = playRound(order, 1000 + d * 31);
      order.forEach((l, i) => { sums[l - 2] += sc[i]; });
    }
  }
  console.log('\nСтол на четверых, средние очки за раунд: ' + [2, 3, 4, 5].map((l, i) => `ур.${l}: ${(sums[i] / (deals * 4)).toFixed(1)}`).join(', '));
}

/** Самообучение: случайный поиск с восхождением; соперники — Мастер (ур.4) и текущая лучшая версия. */
function train(iters, deals) {
  const KEYS = ['pair', 'run', 'gap', 'joker', 'risk', 'danger', 'deck', 'bridgeCard', 'holdKantrame'];
  const LIMITS = { pair: [0, 20], run: [0, 20], gap: [0, 12], joker: [0, 40], risk: [0, 2], danger: [0, 20], deck: [-5, 15], bridgeCard: [0, 8], holdKantrame: [0, 2] };
  let best = trainedWeights();
  setTrainedWeights(best);
  const fitness = seed => duel(5, 4, deals, seed).diff;
  let bestFit = fitness(1);
  console.log(`Старт: ${bestFit.toFixed(2)} очк./раунд против Мастера`);
  const rnd = mulberry32(42);
  for (let it = 1; it <= iters; it++) {
    const cand = { ...best };
    const n = 1 + Math.floor(rnd() * 3);
    for (let k = 0; k < n; k++) {
      const key = KEYS[Math.floor(rnd() * KEYS.length)];
      const [lo, hi] = LIMITS[key];
      cand[key] = Math.min(hi, Math.max(lo, +(cand[key] + (rnd() * 2 - 1) * (hi - lo) * 0.25).toFixed(2)));
    }
    setTrainedWeights(cand);
    const seed = 1 + it * 104729; // новые раздачи на каждой итерации — без подгонки под расклад
    const fit = fitness(seed);
    setTrainedWeights(best);
    const ref = fitness(seed);
    if (fit > ref + 0.5) {
      best = cand;
      bestFit = fit;
      console.log(`#${it}: принято ${fit.toFixed(2)} (было ${ref.toFixed(2)})`, JSON.stringify(best));
    } else {
      console.log(`#${it}: ${fit.toFixed(2)} ≤ ${ref.toFixed(2)}`);
    }
    setTrainedWeights(best);
  }
  const out = Object.fromEntries(Object.keys(BASE_WEIGHTS).map(k => [k, best[k]]));
  fs.writeFileSync(new URL('../server/bot/weights.json', import.meta.url), JSON.stringify(out, null, 2) + '\n');
  console.log('Сохранено в server/bot/weights.json:', out);
}

const [cmd, a, b] = process.argv.slice(2);
if (cmd === 'ladder') ladder(Number(a) || 100);
else if (cmd === 'train') train(Number(a) || 30, Number(b) || 60);
else if (cmd === 'time') {
  const t = Date.now();
  console.log(duel(5, 4, Number(a) || 20), `${Date.now() - t} мс`);
} else console.log('node tools/arena.js ladder|train|time');
