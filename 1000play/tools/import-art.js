// Импорт графики (архив из ТЗ docs/art-brief.md) в public/: сжатие в WebP под размеры экрана и описания JSON.
//   node tools/import-art.js <папка с распакованным архивом>
// Ожидаемые подпапки: deck/ (AS.png…KC.png, JOKER_BLACK.png, JOKER_RED.png), backs/, tables/, badges/, avatars/.
// Импорт дополняет: картинки с тем же id заменяются, остальные уже импортированные остаются.
// Оригиналы в репозиторий не кладутся — только сжатые копии.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { ACHIEVEMENTS } from '../server/achievements.js';

const src = process.argv[2];
if (!src || !fs.existsSync(src)) { console.error('Укажите папку с распакованным архивом'); process.exit(1); }
const pub = new URL('../public/', import.meta.url).pathname;
const CARD = { width: 450, height: 654 };

async function webp(from, to, resize, quality) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  await sharp(from).resize({ ...resize, fit: 'fill' }).webp({ quality, effort: 5 }).toFile(to);
  return fs.statSync(to).size;
}
const kb = n => `${Math.round(n / 1024)} КБ`;

// ---------- колода ----------
async function deck() {
  const dir = path.join(src, 'deck');
  if (!fs.existsSync(dir)) return;
  const out = path.join(pub, 'decks', 'russian');
  const faces = {};
  let total = 0;
  const ranks = { A: 1, J: 11, Q: 12, K: 13 };
  for (const suit of ['S', 'H', 'D', 'C']) {
    for (const r of ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K']) {
      const file = `${r}${suit}.webp`;
      total += await webp(path.join(dir, `${r}${suit}.png`), path.join(out, file), CARD, 86);
      faces[suit + (ranks[r] || Number(r))] = file;
    }
  }
  for (const j of ['JOKER_BLACK', 'JOKER_RED']) {
    total += await webp(path.join(dir, `${j}.png`), path.join(out, `${j}.webp`), CARD, 86);
    faces[j] = `${j}.webp`;
  }
  const ranksRu = { 1: 'Т', 11: 'В', 12: 'Д', 13: 'К' }; // обозначения на значке джокера
  fs.writeFileSync(path.join(out, 'deck.json'), JSON.stringify({ name: 'Русская классическая', attribution: 'Оригинальная графика проекта', ranks: ranksRu, faces }, null, 1));
  console.log(`Колода: 54 карты, ${kb(total)}`);
}

// ---------- рубашки ----------
const BASE_NAMES = { 'back-imperial': 'Имперская', 'back-art-deco': 'Ар-деко', 'back-1000': 'Тысяча' };
const REGIONS = {
  RU: 'Москва', TH: 'Таиланд', AE: 'Дубай', TR: 'Стамбул', KZ: 'Астана', GE: 'Тбилиси',
  AM: 'Армения', UZ: 'Самарканд', BY: 'Беларусь', CN: 'Китай', world: 'Путешественник',
};
async function backs() {
  const dir = path.join(src, 'backs');
  if (!fs.existsSync(dir)) return;
  const listFile = path.join(pub, 'backs', 'backs.json');
  const old = JSON.parse(fs.readFileSync(listFile, 'utf8'));
  const added = [];
  let total = 0;
  for (const name of fs.readdirSync(dir).filter(f => f.endsWith('.png')).sort()) {
    const id = name.replace(/\.png$/, '');
    const file = `${id}.webp`;
    total += await webp(path.join(dir, name), path.join(pub, 'backs', file), CARD, 82);
    if (id === 'gold-ticket') continue;
    // Рубашки талисманов: mascot-<зверь>, открываются, когда этот зверь дорастает до 30-го уровня.
    const MASC = { fox: 'Лиса', bear: 'Медведь', cat: 'Кот', owl: 'Сова', panda: 'Панда', hedgehog: 'Ёж', puma: 'Пума', klaus: 'Клаус', snake: 'Змей', roach: 'Таракан' };
    if (id.startsWith('mascot-') && MASC[id.slice(7)]) { added.push({ id, name: `${MASC[id.slice(7)]}-легенда`, file, group: 'mascot', mascot: id.slice(7) }); continue; } // «Золотой билет» — рубашка колоды с золотой картой сверху, в каталог не входит
    if (BASE_NAMES[id]) added.unshift({ id, name: BASE_NAMES[id], file, group: 'base' });
    else if (id.startsWith('region-')) {
      const code = id.slice(7);
      added.push({ id, name: REGIONS[code] || code, file, group: 'region', region: code === 'world' ? '*' : code });
    } else {
      const a = ACHIEVEMENTS.find(x => x.id === id);
      if (!a) { console.warn('Рубашка без достижения:', id); continue; }
      added.push({ id, name: a.name, file, group: a.secret ? 'secret' : 'achievement', achievement: id });
    }
  }
  // Новые заменяют старые с тем же id; порядок: базовые, затем остальные.
  const ids = new Set(added.map(b => b.id));
  const merged = [...old.filter(b => !ids.has(b.id)), ...added];
  fs.writeFileSync(listFile, JSON.stringify([...merged.filter(b => b.group === 'base'), ...merged.filter(b => b.group !== 'base')], null, 1));
  console.log(`Рубашки: ${added.length} новых, ${kb(total)}`);
}

// ---------- столы ----------
const TABLE_NAMES = {
  'felt-green': 'Зелёное сукно', 'felt-blue': 'Синее сукно', 'felt-burgundy': 'Бордовое сукно', oak: 'Дубовый стол',
  walnut: 'Ореховый стол', tavern: 'Старый трактирный', grandma: 'Бабушкина скатерть', veranda: 'Дачная веранда',
  leather: 'Кожаный кабинет', marble: 'Мраморный зал', casino: 'Казино', train: 'Купе поезда', beach: 'Пляж',
  newyear: 'Новогодний стол', space: 'Космос',
};
async function tables() {
  const dir = path.join(src, 'tables');
  if (!fs.existsSync(dir)) return;
  const listFile = path.join(pub, 'tables', 'tables.json');
  const list = fs.existsSync(listFile) ? JSON.parse(fs.readFileSync(listFile, 'utf8')) : [];
  let total = 0, n = 0;
  for (const [id, name] of Object.entries(TABLE_NAMES)) {
    const from = path.join(dir, `${id}.jpg`);
    if (!fs.existsSync(from)) continue;
    const file = `${id}.webp`;
    total += await webp(from, path.join(pub, 'tables', file), { width: 1920, height: 1200 }, 74);
    const a = ACHIEVEMENTS.find(x => x.table === id);
    // Яркость фона → сила затемнения, чтобы светлый текст интерфейса читался на любом столе.
    const { channels } = await sharp(from).stats();
    const lum = (0.2126 * channels[0].mean + 0.7152 * channels[1].mean + 0.0722 * channels[2].mean) / 255;
    const dim = +Math.min(0.6, Math.max(0.1, (lum - 0.15) * 0.9)).toFixed(2);
    const item = { id, name, file, dim, ...(a ? { achievement: a.id } : {}) };
    const i = list.findIndex(t => t.id === id);
    if (i >= 0) list[i] = item; else list.push(item);
    n++;
  }
  fs.writeFileSync(listFile, JSON.stringify(list, null, 1));
  console.log(`Столы: ${n} обновлено, всего ${list.length}, ${kb(total)}`);
}

// ---------- значки достижений ----------
async function badges() {
  const dir = path.join(src, 'badges');
  if (!fs.existsSync(dir)) return;
  let n = 0;
  let total = 0;
  for (const name of fs.readdirSync(dir).filter(f => f.endsWith('.png'))) {
    total += await webp(path.join(dir, name), path.join(pub, 'badges', name.replace(/\.png$/, '.webp')), { width: 128, height: 128 }, 85);
    n++;
  }
  console.log(`Значки: ${n}, ${kb(total)}`);
}

// ---------- аватарки (файл = id из галереи server/avatars.js или новый id) ----------
const AVATAR_NAMES = {}; // необязательные русские названия для новых id; для известных берётся из галереи
async function avatars() {
  const dir = path.join(src, 'avatars');
  if (!fs.existsSync(dir)) return;
  const listFile = path.join(pub, 'avatars', 'avatars.json');
  const list = fs.existsSync(listFile) ? JSON.parse(fs.readFileSync(listFile, 'utf8')) : [];
  let total = 0, n = 0;
  for (const name of fs.readdirSync(dir).filter(f => f.endsWith('.png')).sort()) {
    const id = name.replace(/\.png$/, '');
    const file = `${id}.webp`;
    total += await webp(path.join(dir, name), path.join(pub, 'avatars', file), { width: 192, height: 192 }, 84);
    const item = { id, file, ...(AVATAR_NAMES[id] ? { name: AVATAR_NAMES[id] } : {}) };
    const i = list.findIndex(a => a.id === id);
    if (i >= 0) list[i] = item; else list.push(item);
    n++;
  }
  fs.writeFileSync(listFile, JSON.stringify(list, null, 1));
  console.log(`Аватарки: ${n}, ${kb(total)}`);
}

// ---------- медали живых номинаций (золото от GPT; серебро и бронза — перекраска) и нашивки званий ----------
async function medals() {
  const dir = path.join(src, 'medals');
  if (!fs.existsSync(dir)) return;
  const out = path.join(pub, 'medals');
  fs.mkdirSync(out, { recursive: true });
  let n = 0;
  for (const name of fs.readdirSync(dir).filter(f => f.endsWith('.png'))) {
    const id = name.replace(/\.png$/, '');
    const from = path.join(dir, name);
    const size = { width: 96, height: 96 };
    await sharp(from).resize(size).webp({ quality: 86 }).toFile(path.join(out, `${id}-0.webp`));
    // Серебро: без насыщенности, чуть светлее. Бронза: тёплый сдвиг оттенка, темнее.
    await sharp(from).resize(size).modulate({ saturation: 0.08, brightness: 1.08 }).webp({ quality: 86 }).toFile(path.join(out, `${id}-1.webp`));
    await sharp(from).resize(size).modulate({ saturation: 0.75, brightness: 0.82, hue: -18 }).webp({ quality: 86 }).toFile(path.join(out, `${id}-2.webp`));
    n++;
  }
  console.log(`Медали: ${n} × 3 металла`);
}
async function ranks() {
  const dir = path.join(src, 'ranks');
  if (!fs.existsSync(dir)) return;
  const out = path.join(pub, 'ranks');
  fs.mkdirSync(out, { recursive: true });
  let n = 0;
  for (const name of fs.readdirSync(dir).filter(f => f.endsWith('.png'))) {
    await sharp(path.join(dir, name)).resize({ width: 64, height: 64 }).webp({ quality: 88 }).toFile(path.join(out, name.replace(/\.png$/, '.webp')));
    n++;
  }
  console.log(`Нашивки званий: ${n}`);
}

await deck();
await backs();
await tables();
await badges();
await avatars();
await medals();
await ranks();
// Талисманы по ступеням (fox-baby.png …), открытки остановок (RU.png …), праздничные баннеры (newyear.png …).
for (const [dir, size, q] of [['bots', { width: 320, height: 320 }, 84], ['mascots', { width: 160, height: 160 }, 86], ['postcards', { width: 640, height: 400 }, 80], ['events', { width: 1600, height: 400 }, 78]]) {
  const from = path.join(src, dir);
  if (!fs.existsSync(from)) continue;
  const out = path.join(pub, dir);
  fs.mkdirSync(out, { recursive: true });
  let n = 0;
  for (const name of fs.readdirSync(from).filter(f => f.endsWith('.png'))) {
    await sharp(path.join(from, name)).resize({ ...size, fit: 'cover' }).webp({ quality: q }).toFile(path.join(out, name.replace(/\.png$/, '.webp')));
    n++;
  }
  console.log(`${dir}: ${n}`);
}
