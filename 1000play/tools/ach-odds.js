// Вероятность каждого достижения по партиям ботов — через тот же код начисления, что на сайте.
//   node tools/ach-odds.js [партий на конфигурацию] [потоков] [2p|4p|all] [смещение зерна]
// Большие объёмы лучше гонять кусками: несколько запусков с разным смещением, потом ach-report.js склеит файлы.
// Каждое место в каждой партии — новая учётная запись, поэтому «открыто за партию» = вероятность за одну партию.
// Конфигурации: 2 и 4 игрока, уровень каждого места случайно 3–5 (сильные игроки).
// Накопительные (100 побед, 10 000 очков…) считаются по средним приростам статистики за партию.
// Результат: JSON в stdout (и сводка в stderr).
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CONFIGS = [{ key: '2p', n: 2 }, { key: '4p', n: 4 }];
const STAT_KEYS = ['games', 'wins', 'losses', 'duel_wins', 'rounds', 'round_wins', 'kantrame', 'points', 'additions', 'bridge_takes', 'swaps'];

function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function work({ n, games, seed, dir }) {
  process.env.DATA_DIR = dir;
  const E = await import('../server/engine.js');
  const { botStep } = await import('../server/bot/index.js');
  const { processEvents } = await import('../server/achievements.js');
  const { db, users, unlocks, stats } = await import('../server/db.js');
  db.pragma('synchronous = OFF');
  const rnd = mulberry32(seed);
  const counts = {};
  const sums = Object.fromEntries(STAT_KEYS.map(k => [k, 0]));
  let seats = 0, rounds = 0, stalled = 0;
  // Подробная статистика прогона по событиям движка.
  const x = { turns: 0, deckDraws: 0, bridgeTakes: 0, bridgeCards: 0, meldsNew: 0, adds: 0, swaps: 0, jokersMelded: 0,
    opens: 0, openSum: 0, closedRounds: 0, deadRounds: 0, kantrame: 0, setsClosed: 0,
    roundScoreMin: Infinity, roundScoreMax: -Infinity, roundScoreSum: 0, roundScoreN: 0, winScoreSum: 0,
    gameRoundsMin: Infinity, gameRoundsMax: 0, finalMax: -Infinity, finalMin: Infinity, winnerTotalSum: 0, levelWins: { 3: 0, 4: 0, 5: 0 }, levelSeats: { 3: 0, 4: 0, 5: 0 } };
  const look = ev => {
    switch (ev.type) {
      case 'turnEnd': x.turns++; if (ev.info.drew === 'deck') x.deckDraws++; break;
      case 'bridge': x.bridgeTakes++; x.bridgeCards += ev.count; break;
      case 'meld': if (ev.created) x.meldsNew++; else x.adds++; break;
      case 'swap': x.swaps++; break;
      case 'open': x.opens++; x.openSum += ev.value; break;
      case 'setClosed': x.setsClosed++; break;
      case 'roundEnd':
        if (ev.winner == null) x.deadRounds++; else { x.closedRounds++; x.winScoreSum += ev.scores[ev.winner].score; }
        if (ev.kantrame) x.kantrame++;
        for (const s of ev.scores) if (!s.out) {
          x.roundScoreMin = Math.min(x.roundScoreMin, s.score); x.roundScoreMax = Math.max(x.roundScoreMax, s.score);
          x.roundScoreSum += s.score; x.roundScoreN++;
        }
        break;
    }
  };
  for (let k = 0; k < games; k++) {
    const ids = Array.from({ length: n }, (_, i) => users.create(`s${seed}_${k}_${i}`, 'x').id);
    const g = E.newGame(ids.map((id, i) => ({ id: 'p' + i, name: 'P' + i, bot: true, level: 3 + Math.floor(rnd() * 3) })), { rnd });
    let steps = 0;
    while (!g.finished && steps < 100000) {
      if (!g.state || g.state.roundOver) E.startRound(g, rnd);
      else botStep(g, g.state.turn, rnd, rnd);
      const evs = E.drainEvents(g);
      evs.forEach(look);
      processEvents(g, evs, seat => ids[seat]);
      if (g.state?.log.length > 200) g.state.log.splice(0, 100);
      steps++;
    }
    if (!g.finished) { stalled++; continue; }
    rounds += g.round;
    x.gameRoundsMin = Math.min(x.gameRoundsMin, g.round); x.gameRoundsMax = Math.max(x.gameRoundsMax, g.round);
    for (const [i, p] of g.players.entries()) {
      x.finalMax = Math.max(x.finalMax, p.total); x.finalMin = Math.min(x.finalMin, p.total);
      x.levelSeats[p.level]++; if (g.winners.includes(i)) x.levelWins[p.level]++;
    }
    x.winnerTotalSum += g.players[g.winners[0]].total;
    for (const id of ids) {
      seats++;
      for (const u of unlocks.list(id)) {
        const key = String(u.item).replace(/^ach:/, '');
        counts[key] = (counts[key] || 0) + 1;
      }
      const s = stats.get(id);
      for (const key of STAT_KEYS) sums[key] += s[key] || 0;
    }
  }
  return { counts, sums, seats, games: games - stalled, rounds, stalled, x };
}

/** Сложение подробной статистики потоков (минимумы, максимумы, суммы и счётчики по уровням). */
export function mergeX(a, b) {
  if (!a) return structuredClone(b);
  for (const [k, v] of Object.entries(b)) {
    if (typeof v === 'object') for (const [l, n] of Object.entries(v)) a[k][l] = (a[k][l] || 0) + n;
    else if (/Min$/.test(k)) a[k] = Math.min(a[k], v);
    else if (/Max$/.test(k)) a[k] = Math.max(a[k], v);
    else a[k] += v;
  }
  return a;
}

if (!isMainThread) {
  work(workerData).then(r => parentPort.postMessage(r));
} else if (process.argv[1] && fileURLToPath(import.meta.url) === (await import('node:path')).resolve(process.argv[1])) {
  const total = Number(process.argv[2] || 400);
  const threads = Number(process.argv[3] || os.cpus().length);
  const self = fileURLToPath(import.meta.url);
  const out = {};
  const only = process.argv[4] || 'all';
  const shift = Number(process.argv[5] || 0);
  for (const cfg of CONFIGS.filter(c => only === 'all' || c.key === only)) {
    const t0 = Date.now();
    const per = Math.ceil(total / threads);
    const parts = await Promise.all(Array.from({ length: threads }, (_, w) => new Promise((resolve, reject) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ach-odds-'));
      const wk = new Worker(self, { workerData: { n: cfg.n, games: per, seed: 1000 * cfg.n + w + 1 + 7919 * shift, dir } });
      wk.on('message', r => { fs.rmSync(dir, { recursive: true, force: true }); resolve(r); });
      wk.on('error', reject);
    })));
    const agg = { counts: {}, sums: Object.fromEntries(STAT_KEYS.map(k => [k, 0])), seats: 0, games: 0, rounds: 0, stalled: 0 };
    for (const p of parts) {
      for (const [k, v] of Object.entries(p.counts)) agg.counts[k] = (agg.counts[k] || 0) + v;
      for (const k of STAT_KEYS) agg.sums[k] += p.sums[k];
      for (const k of ['seats', 'games', 'rounds', 'stalled']) agg[k] += p[k];
      agg.x = mergeX(agg.x, p.x);
    }
    out[cfg.key] = agg;
    console.error(`${cfg.key}: ${agg.games} партий, ${agg.rounds} раундов, ${((Date.now() - t0) / 1000).toFixed(0)} с`);
  }
  process.stdout.write(JSON.stringify(out, null, 1));
}
