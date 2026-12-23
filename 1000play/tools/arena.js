// Арена ботов: проверка силы уровней и самообучение весов Гроссмейстера.
//   node tools/arena.js ladder [раздач]        — таблица «уровень против уровня»
//   node tools/arena.js train duel|table [итераций] [раздач] — подбор весов уровня 5 → server/bot/weights.json
// Каждая раздача играется дважды с обменом мест (одинаковые карты) — так случайность расклада сокращается.
import fs from 'node:fs';
import * as E from '../server/engine.js';
import { botStep, BASE_WEIGHTS, setTrainedWeights } from '../server/bot/index.js';

function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Один раунд; seats — уровни (числа) или { level, weights } по местам. Возвращает очки раунда по местам. */
export function playRound(seats, seed) {
  const rnd = mulberry32(seed);
  const spec = seats.map(s => (typeof s === 'number' ? { level: s } : s));
  const g = E.newGame(spec.map((s, i) => ({ id: 'p' + i, name: 'P' + i, bot: true, level: s.level })), { rnd });
  spec.forEach((s, i) => { if (s.weights) g.players[i].weights = s.weights; });
  g.round = 1; // не первый раунд: штрафы считаются полностью
  g.dealer = seats.length - 2 < 0 ? 0 : seats.length - 2; // startRound сдвинет сдающего: первым ходит место 0
  E.startRound(g, rnd);
  let guard = 0;
  while (!g.state.roundOver && guard++ < 5000) botStep(g, g.state.turn, rnd);
  return g.state.roundResult ? g.state.roundResult.scores.map(s => s.score) : seats.map(() => 0);
}

/** Разница очков A − B за раунд (1 на 1, deals раздач × 2 рассадки): среднее, стандартная ошибка, доля побед. */
export function duel(a, b, deals, seed0 = 1) {
  const diffs = [];
  let winsA = 0;
  for (let d = 0; d < deals; d++) {
    const s = seed0 + d * 7919;
    const r1 = playRound([a, b], s);
    const r2 = playRound([b, a], s);
    const x = ((r1[0] - r1[1]) + (r2[1] - r2[0])) / 2; // пара раздач — одно наблюдение
    diffs.push(x);
    winsA += (r1[0] > r1[1]) + (r2[1] > r2[0]);
  }
  const mean = diffs.reduce((p, x) => p + x, 0) / deals;
  const sd = Math.sqrt(diffs.reduce((p, x) => p + (x - mean) ** 2, 0) / Math.max(1, deals - 1));
  return { diff: mean, se: sd / Math.sqrt(deals), winRate: winsA / (2 * deals) };
}

/** Стол на четверых: A на местах 0 и 2, B на 1 и 3, все 4 сдвига рассадки. Разница средних очков A − B. */
export function table4(a, b, deals, seed0 = 1) {
  const diffs = [];
  for (let d = 0; d < deals; d++) {
    let x = 0;
    for (let shift = 0; shift < 4; shift++) {
      const seats = [0, 1, 2, 3].map(i => ((i + shift) % 2 === 0 ? a : b));
      const sc = playRound(seats, seed0 + d * 6151);
      seats.forEach((s, i) => { x += (s === a ? 1 : -1) * sc[i] / 2; });
    }
    diffs.push(x / 4);
  }
  const mean = diffs.reduce((p, v) => p + v, 0) / deals;
  const sd = Math.sqrt(diffs.reduce((p, v) => p + (v - mean) ** 2, 0) / Math.max(1, deals - 1));
  return { diff: mean, se: sd / Math.sqrt(deals) };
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

/**
 * Самообучение: кандидат (мутация лучших весов) играет против текущих лучших на одних и тех же раздачах.
 * mode 'duel' — партии вдвоём, 'table' — стол на четверых. Изменение принимается, только если выигрыш
 * больше двух стандартных ошибок.
 */
function train(mode, iters, deals) {
  const KEYS = ['pair', 'run', 'gap', 'joker', 'risk', 'danger', 'deck', 'bridgeCard', 'holdKantrame'];
  const LIMITS = { pair: [0, 20], run: [0, 20], gap: [0, 12], joker: [0, 40], risk: [0, 2], danger: [0, 20], deck: [-5, 15], bridgeCard: [0, 8], holdKantrame: [0, 2] };
  const play = mode === 'duel' ? duel : table4;
  const n = mode === 'duel' ? deals : Math.ceil(deals / 2);
  let best = { ...BASE_WEIGHTS };
  const rnd = mulberry32(mode === 'duel' ? 42 : 4242);
  let accepted = 0;
  for (let it = 1; it <= iters; it++) {
    const cand = { ...best };
    const k = 1 + Math.floor(rnd() * 2);
    for (let j = 0; j < k; j++) {
      const key = KEYS[Math.floor(rnd() * KEYS.length)];
      const [lo, hi] = LIMITS[key];
      cand[key] = Math.min(hi, Math.max(lo, +(cand[key] + (rnd() * 2 - 1) * (hi - lo) * 0.2).toFixed(2)));
    }
    const r = play({ level: 5, weights: cand }, { level: 5, weights: best }, n, 1 + it * 104729);
    const ok = r.diff > 2 * r.se;
    if (ok) { best = cand; accepted++; }
    console.log(`#${it}: ${r.diff.toFixed(2)} ± ${r.se.toFixed(2)} ${ok ? 'ПРИНЯТО ' + JSON.stringify(best) : ''}`);
  }
  const check = play({ level: 5, weights: best }, 4, n * 2, 999331);
  console.log(`Принято изменений: ${accepted}. Против Мастера (${mode}): ${check.diff.toFixed(2)} ± ${check.se.toFixed(2)} очк./раунд`);
  const file = new URL('../server/bot/weights.json', import.meta.url);
  let all = {};
  try { all = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* нет файла */ }
  all[mode] = Object.fromEntries(Object.keys(BASE_WEIGHTS).map(key => [key, best[key]]));
  fs.writeFileSync(file, JSON.stringify(all, null, 2) + '\n');
  setTrainedWeights(mode, all[mode]);
  console.log(`Сохранено в server/bot/weights.json (${mode}):`, all[mode]);
}

const [cmd, a, b] = process.argv.slice(2);
if (cmd === 'ladder') ladder(Number(a) || 100);
else if (cmd === 'train') train(a === 'table' ? 'table' : 'duel', Number(b) || 60, Number(process.argv[5]) || 300);
else if (cmd === 'time') {
  const t = Date.now();
  console.log(duel(5, 4, Number(a) || 20), `${Date.now() - t} мс`);
} else console.log('node tools/arena.js ladder|train|time');
