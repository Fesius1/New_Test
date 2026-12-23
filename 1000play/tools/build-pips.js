// Числовые карты 2–10 из подложки и значков мастей (путь Б из docs/decks-brief.md).
//   node tools/build-pips.js <папка колоды> [--ranks ru] [--ink-dark #111 --ink-red #C8102E]
// В папке: BLANK.png (750×1089, пустая карта колоды), SUIT_S.png SUIT_H.png SUIT_D.png SUIT_C.png (прозрачный фон).
// Пишет в ту же папку 2S.png … 10C.png. Значки в нижней половине карты перевёрнуты, как в классических колодах.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const [dir, ...rest] = process.argv.slice(2);
if (!dir) { console.error('node tools/build-pips.js <папка колоды>'); process.exit(1); }
const opt = {};
for (let i = 0; i < rest.length; i += 2) opt[rest[i].replace(/^--/, '')] = rest[i + 1];
const INK = { S: opt['ink-dark'] || '#111111', C: opt['ink-dark'] || '#111111', H: opt['ink-red'] || '#C8102E', D: opt['ink-red'] || '#C8102E' };

// Классическая раскладка: доли ширины и высоты поля для значков.
const X = [0.3, 0.5, 0.7], R = [0.17, 0.385, 0.615, 0.83];
const L = (x, y) => ({ x, y });
export const LAYOUT = {
  2: [L(X[1], R[0]), L(X[1], R[3])],
  3: [L(X[1], R[0]), L(X[1], 0.5), L(X[1], R[3])],
  4: [L(X[0], R[0]), L(X[2], R[0]), L(X[0], R[3]), L(X[2], R[3])],
  5: [L(X[0], R[0]), L(X[2], R[0]), L(X[1], 0.5), L(X[0], R[3]), L(X[2], R[3])],
  6: [L(X[0], R[0]), L(X[2], R[0]), L(X[0], 0.5), L(X[2], 0.5), L(X[0], R[3]), L(X[2], R[3])],
  7: [L(X[0], R[0]), L(X[2], R[0]), L(X[1], 0.335), L(X[0], 0.5), L(X[2], 0.5), L(X[0], R[3]), L(X[2], R[3])],
  8: [L(X[0], R[0]), L(X[2], R[0]), L(X[1], 0.335), L(X[0], 0.5), L(X[2], 0.5), L(X[1], 0.665), L(X[0], R[3]), L(X[2], R[3])],
  9: [L(X[0], R[0]), L(X[2], R[0]), L(X[0], R[1]), L(X[2], R[1]), L(X[1], 0.5), L(X[0], R[2]), L(X[2], R[2]), L(X[0], R[3]), L(X[2], R[3])],
  10: [L(X[0], R[0]), L(X[2], R[0]), L(X[1], 0.275), L(X[0], R[1]), L(X[2], R[1]), L(X[0], R[2]), L(X[2], R[2]), L(X[1], 0.725), L(X[0], R[3]), L(X[2], R[3])],
};

async function main() {
  const blank = path.join(dir, 'BLANK.png');
  const { width: W, height: H } = await sharp(blank).metadata();
  const big = Math.round(W * 0.17), tight = Math.round(W * 0.145), small = Math.round(W * 0.1);
  const suits = {};
  for (const s of ['S', 'H', 'D', 'C']) {
    const file = path.join(dir, `SUIT_${s}.png`);
    const at = async n => { const up = await sharp(file).resize(n, n, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer(); return { up, down: await sharp(up).rotate(180).png().toBuffer() }; };
    suits[s] = { [big]: await at(big), [tight]: await at(tight), idx: await sharp(file).resize(small, small, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer() };
  }
  // Поле значков: отступ от краёв под индексы.
  const fx = W * 0.2, fy = H * 0.1, fw = W * 0.6, fh = H * 0.8;
  for (let rank = 2; rank <= 10; rank++) {
    for (const s of ['S', 'H', 'D', 'C']) {
      const pip = rank >= 9 ? tight : big; // на 9 и 10 значки чуть меньше, чтобы не теснились
      const layers = LAYOUT[rank].map(p => ({
        input: p.y > 0.5 ? suits[s][pip].down : suits[s][pip].up,
        left: Math.round(fx + p.x * fw - pip / 2), top: Math.round(fy + p.y * fh - pip / 2),
      }));
      // Индекс: цифра и маленький значок; перевёрнутая копия в правом нижнем углу.
      const font = Math.round(W * 0.15);
      const text = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(W * 0.22)}" height="${Math.round(font * 1.1)}">
        <text x="50%" y="${Math.round(font * 0.92)}" text-anchor="middle" font-family="Golos Text, DejaVu Sans, sans-serif" font-weight="700"
          font-size="${font}" letter-spacing="${rank === 10 ? -font * 0.08 : 0}" fill="${INK[s]}">${rank}</text></svg>`);
      const label = await sharp({ create: { width: Math.round(W * 0.22), height: Math.round(font * 1.1 + small + 6), channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
        .composite([{ input: text, left: 0, top: 0 }, { input: suits[s].idx, left: Math.round((W * 0.22 - small) / 2), top: Math.round(font * 1.1 + 2) }])
        .png().toBuffer();
      const flipped = await sharp(label).rotate(180).png().toBuffer();
      const lm = await sharp(label).metadata();
      layers.push({ input: label, left: Math.round(W * 0.01), top: Math.round(H * 0.025) });
      layers.push({ input: flipped, left: Math.round(W * 0.99 - lm.width), top: Math.round(H * 0.975 - lm.height) });
      await sharp(blank).composite(layers).png().toFile(path.join(dir, `${rank}${s}.png`));
    }
  }
  console.log(`Готово: 36 числовых карт в ${dir}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) await main();
