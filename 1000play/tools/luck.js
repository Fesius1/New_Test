// Сколько в «Тысяче Благого» зависит от игрока, а сколько — от раздачи и соперников.
//   node tools/luck.js [раздач] [партий]
// 1) Раунды: одни и те же раздачи играются всеми сочетаниями «свой уровень × уровень соперников»;
//    дисперсия очков игрока раскладывается на: раздачу (везение), свои решения, решения соперников, взаимодействия.
// 2) Партии до 1000: вероятность победы уровня A над уровнем B.
// Колода и пересборка моста идут от отдельного генератора, не зависящего от решений ботов.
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

/** Раунд: levels по местам, seed — раздача. Очки по местам. */
function round(levels, seed) {
  const deck = mulberry32(seed);
  const bots = mulberry32(seed ^ 0x9e3779b9);
  const g = E.newGame(levels.map((level, i) => ({ id: 'p' + i, name: 'P' + i, bot: true, level })), { rnd: deck });
  g.round = 1;
  g.dealer = levels.length - 2 < 0 ? 0 : levels.length - 2;
  E.startRound(g, deck);
  for (let k = 0; !g.state.roundOver && k < 5000; k++) botStep(g, g.state.turn, bots, deck);
  return g.state.roundResult ? g.state.roundResult.scores.map(s => s.score) : levels.map(() => 0);
}

/** Очки «своего» игрока уровня P против соперников уровня Q (n игроков), усреднение по всем местам. */
function ownScore(P, Q, n, seed) {
  let sum = 0;
  for (let seat = 0; seat < n; seat++) {
    const levels = Array.from({ length: n }, (_, i) => (i === seat ? P : Q));
    sum += round(levels, seed)[seat];
  }
  return sum / n;
}

function anova(levels, n, deals) {
  const L = levels.length;
  const S = []; // S[d][p][q]
  for (let d = 0; d < deals; d++) {
    S.push(levels.map(P => levels.map(Q => ownScore(P, Q, n, 1 + d * 7919))));
  }
  const mean = arr => arr.reduce((a, b) => a + b, 0) / arr.length;
  const all = S.flat(2);
  const m = mean(all);
  const mD = S.map(x => mean(x.flat()));
  const mP = levels.map((_, p) => mean(S.flatMap(x => x[p])));
  const mQ = levels.map((_, q) => mean(S.flatMap(x => x.map(r => r[q]))));
  const mPQ = levels.map((_, p) => levels.map((_, q) => mean(S.map(x => x[p][q]))));
  const sq = v => v * v;
  const SST = all.reduce((a, v) => a + sq(v - m), 0);
  const SSD = L * L * mD.reduce((a, v) => a + sq(v - m), 0);
  const SSP = deals * L * mP.reduce((a, v) => a + sq(v - m), 0);
  const SSQ = deals * L * mQ.reduce((a, v) => a + sq(v - m), 0);
  let SSPQ = 0;
  levels.forEach((_, p) => levels.forEach((_, q) => { SSPQ += deals * sq(mPQ[p][q] - mP[p] - mQ[q] + m); }));
  const SSR = SST - SSD - SSP - SSQ - SSPQ; // раздача × решения (как раздача «легла» под конкретную игру)
  const pct = v => (100 * v / SST).toFixed(1).padStart(5) + ' %';
  console.log(`\n${n} игрока, уровни ${levels.join('–')}, ${deals} раздач (стандартное отклонение очков игрока за раунд: ${Math.sqrt(SST / all.length).toFixed(0)})`);
  console.log(`  раздача (чистое везение)              ${pct(SSD)}`);
  console.log(`  свои решения                          ${pct(SSP)}`);
  console.log(`  решения соперников                    ${pct(SSQ)}`);
  console.log(`  свои × соперников                     ${pct(SSPQ)}`);
  console.log(`  раздача × решения (как легли карты    ${pct(SSR)}`);
  console.log(`   именно под эти ходы)`);
  console.log('  средние очки игрока за раунд по своему уровню: ' + levels.map((l, i) => `ур.${l} ${mP[i].toFixed(0)}`).join(', '));
}

/** Партия до 1000 один на один; доля побед A. */
let roundsPlayed = 0;
let gamesPlayed = 0;
function gameWins(a, b, games) {
  let wins = 0;
  for (let k = 0; k < games; k++) {
    const deck = mulberry32(5000 + k);
    const bots = mulberry32(9000 + k);
    const levels = k % 2 ? [b, a] : [a, b];
    const g = E.newGame(levels.map((level, i) => ({ id: 'p' + i, name: 'P' + i, bot: true, level })), { rnd: deck });
    while (!g.finished) {
      if (!g.state || g.state.roundOver) E.startRound(g, deck);
      else botStep(g, g.state.turn, bots, deck);
    }
    roundsPlayed += g.round;
    gamesPlayed++;
    const aSeat = k % 2 ? 1 : 0;
    if (g.winners.includes(aSeat)) wins += g.winners.length > 1 ? 0.5 : 1;
  }
  return wins / games;
}

const deals = Number(process.argv[2]) || 150;
const games = Number(process.argv[3]) || 300;
anova([3, 4, 5], 2, deals);
anova([3, 4, 5], 4, deals);
anova([1, 2, 3, 4, 5], 2, deals);
console.log(`\nПартии до 1000 один на один (${games} партий на пару, места чередуются):`);
for (const [a, b] of [[5, 5], [5, 4], [5, 3], [5, 2], [5, 1], [4, 3], [4, 2], [4, 1], [3, 2], [3, 1], [2, 1]]) {
  console.log(`  ур.${a} против ур.${b}: побед ${(100 * gameWins(a, b, games)).toFixed(1)} %`);
}
console.log(`\nВ среднем раундов в партии один на один: ${(roundsPlayed / gamesPlayed).toFixed(1)}`);
