// Таблица вероятностей достижений из результата tools/ach-odds.js (markdown в stdout).
//   node tools/ach-report.js odds1.json [odds2.json …] — файлы складываются
import fs from 'node:fs';
import { ACHIEVEMENTS } from '../server/achievements.js';

const d = {};
for (const file of process.argv.slice(2)) {
  for (const [key, part] of Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')))) {
    const t = (d[key] ??= { counts: {}, sums: {}, seats: 0, games: 0, rounds: 0, stalled: 0 });
    for (const [k, v] of Object.entries(part.counts)) t.counts[k] = (t.counts[k] || 0) + v;
    for (const [k, v] of Object.entries(part.sums)) t.sums[k] = (t.sums[k] || 0) + v;
    for (const k of ['seats', 'games', 'rounds', 'stalled']) t[k] += part[k];
  }
}
const RAR = { common: 'обычное', rare: 'редкое', epic: 'эпическое', legendary: 'легендарное' };

// Накопительные: порог по статистике.
const CUMULATIVE = {
  bridge_master: ['bridge_takes', 10], generous: ['additions', 20], closes_10: ['round_wins', 10], closes_100: ['round_wins', 100],
  closes_500: ['round_wins', 500], kantrame_10: ['kantrame', 10], wins_5: ['wins', 5], wins_10: ['wins', 10], wins_50: ['wins', 50],
  wins_100: ['wins', 100], duelist: ['duel_wins', 10], regular: ['games', 100], games_1000: ['games', 1000], eternal_student: ['losses', 10],
  points_1000: ['points', 1000], points_10000: ['points', 10000], points_100000: ['points', 100000], illusionist: ['swaps', 10],
  bridge_keeper: ['bridge_takes', 100], t_newcomer: ['games', 5], t_carpenter: ['games', 25], t_innkeeper: ['rounds', 100],
  t_marble: ['rounds', 500], t_highroller: ['games', 300],
};
const STREAK = { streak_3: 3, streak_5: 5 };
const OUTSIDE = {
  night_owl: 'время суток', week: 'календарь', t_lodger: 'календарь', t_tea: 'календарь', t_dacha: 'календарь',
  t_summer: 'календарь', t_newyear: 'календарь', t_veteran: 'календарь', t_cabinetmaker: 'время за столом',
  t_gentleman: 'время за столом', t_fellow: 'живые соперники', big_table: 'стол на 6+', full_table: 'стол на 8',
  bridge_twice: 'боты так не ходят',
};

const fmtP = (x, n) => {
  if (x === 0) return `< ${(300 / n).toFixed(n > 10000 ? 3 : 2)} %`; // «правило трёх»: 95 % верхняя граница
  const p = 100 * x / n;
  return p >= 10 ? `${p.toFixed(1)} %` : p >= 1 ? `${p.toFixed(2)} %` : `${p.toFixed(3)} %`;
};
const oneIn = (x, n) => (x && x / n < 0.5 ? ` (1 из ${Math.round(n / x).toLocaleString('ru-RU')})` : '');
const games = (need, per) => Math.ceil(need / per);
const plural = (n, one, few, many) => {
  const m10 = n % 10, m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
};
const gamesText = n => `≈ ${n.toLocaleString('ru-RU')} ${plural(n, 'партия', 'партии', 'партий')}`;

function expected(a) {
  if (CUMULATIVE[a.id]) {
    const [k, need] = CUMULATIVE[a.id];
    return ['2p', '4p'].map(c => {
      const per = d[c].sums[k] / d[c].seats;
      return per > 0 ? gamesText(games(need, per)) : '—';
    });
  }
  if (STREAK[a.id]) {
    return ['2p', '4p'].map(c => {
      const p = d[c].sums.wins / d[c].seats, k = STREAK[a.id];
      return gamesText(Math.round((1 - p ** k) / ((1 - p) * p ** k)));
    });
  }
  return null;
}

const rows = [];
rows.push('| Достижение | Редкость | Вдвоём, за партию | Вчетвером, за партию |', '|---|---|---|---|');
for (const a of ACHIEVEMENTS) {
  const exp = expected(a);
  let cells;
  if (exp) cells = exp;
  else if (OUTSIDE[a.id]) cells = [`зависит: ${OUTSIDE[a.id]}`, '—'];
  else cells = ['2p', '4p'].map(c => {
    const x = d[c].counts[a.id] || 0, n = d[c].seats;
    return fmtP(x, n) + oneIn(x, n);
  });
  rows.push(`| ${a.name}${a.secret ? ' (секрет)' : ''} | ${RAR[a.rarity]} | ${cells[0]} | ${cells[1]} |`);
}

const s2 = d['2p'], s4 = d['4p'];
console.log(`Симуляция: ${s2.games.toLocaleString('ru-RU')} партий вдвоём (${s2.rounds.toLocaleString('ru-RU')} раундов) и ${s4.games.toLocaleString('ru-RU')} партий вчетвером (${s4.rounds.toLocaleString('ru-RU')} раундов), боты уровней 3–5.`);
console.log(`Средняя партия: вдвоём ${(s2.rounds / s2.games).toFixed(1)} раунда, вчетвером ${(s4.rounds / s4.games).toFixed(1)}.\n`);
console.log(rows.join('\n'));
