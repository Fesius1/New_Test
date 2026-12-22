// Импорт колоды из папки с картинками вида AS.png, 10H.png, JC.png… (+ джокеры и рубашка) в public/decks/<id>.
//   node tools/import-deck.js <папка> <id> "<Название>" [--joker-black Joker2.png] [--joker-red Joker1.png]
//        [--swap 7H:8H] [--back card-back.png --back-id mine --back-name "Моя рубашка"] [--ranks ru] [--season 12,1,2]
// Пропорции карт берутся из картинок (deck.json → aspect), картинки сжимаются в WebP под размеры экрана.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const [src, id, name, ...rest] = process.argv.slice(2);
if (!src || !id || !name) { console.error('node tools/import-deck.js <папка> <id> "<Название>" [опции]'); process.exit(1); }
const opt = {};
for (let i = 0; i < rest.length; i += 2) opt[rest[i].replace(/^--/, '')] = rest[i + 1];

const pub = new URL('../public/', import.meta.url).pathname;
const out = path.join(pub, 'decks', id);
fs.mkdirSync(out, { recursive: true });

const RANKS = { A: 1, J: 11, Q: 12, K: 13 };
const swaps = new Map();
for (const pair of (opt.swap || '').split(',').filter(Boolean)) {
  const [a, b] = pair.split(':');
  swaps.set(a, b); swaps.set(b, a);
}

const first = await sharp(path.join(src, 'AS.png')).metadata();
const aspect = +(first.height / first.width).toFixed(4);
const size = { width: 450, height: Math.round(450 * aspect) };
const webp = (from, to, q = 86) => sharp(from).resize({ ...size, fit: 'fill' }).webp({ quality: q, effort: 5 }).toFile(to);

const faces = {};
let total = 0;
for (const suit of ['S', 'H', 'D', 'C']) {
  for (const r of ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K']) {
    const key = r + suit;
    const file = `${key}.webp`;
    // Подписи файлов в исходнике бывают перепутаны — --swap 7H:8H меняет их местами.
    const info = await webp(path.join(src, `${swaps.get(key) || key}.png`), path.join(out, file));
    total += info.size;
    faces[suit + (RANKS[r] || Number(r))] = file;
  }
}
for (const [k, f] of [['JOKER_BLACK', opt['joker-black'] || 'JOKER_BLACK.png'], ['JOKER_RED', opt['joker-red'] || 'JOKER_RED.png']]) {
  total += (await webp(path.join(src, f), path.join(out, `${k}.webp`))).size;
  faces[k] = `${k}.webp`;
}
const ranks = opt.ranks === 'ru' ? { 1: 'Т', 11: 'В', 12: 'Д', 13: 'К' } : undefined;
// --season 12,1,2 — сезонная колода: выбрать можно только в эти месяцы.
const season = opt.season ? opt.season.split(',').map(Number).filter(m => m >= 1 && m <= 12) : null;
fs.writeFileSync(path.join(out, 'deck.json'), JSON.stringify({ name, attribution: opt.attribution || 'Колода игрока', aspect, ...(ranks ? { ranks } : {}), ...(season?.length ? { season } : {}), faces }, null, 1));
console.log(`Колода ${id}: 54 карты, ${Math.round(total / 1024)} КБ, пропорция ${aspect}`);

if (opt.back) {
  const backsFile = path.join(pub, 'backs', 'backs.json');
  const backs = JSON.parse(fs.readFileSync(backsFile, 'utf8')).filter(b => b.id !== opt['back-id']);
  const file = `${opt['back-id']}.webp`;
  const info = await sharp(opt.back).resize({ width: 450, height: 654, fit: 'fill' }).webp({ quality: 84, effort: 5 }).toFile(path.join(pub, 'backs', file));
  backs.unshift({ id: opt['back-id'], name: opt['back-name'] || 'Моя рубашка', file, group: 'base' });
  fs.writeFileSync(backsFile, JSON.stringify(backs, null, 1));
  console.log(`Рубашка ${opt['back-id']}: ${Math.round(info.size / 1024)} КБ`);
}
