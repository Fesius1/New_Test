// Особые подарки от создателя: аватарка «Червовая дама» с лицом игрока (из её фото-аватарки).
// Делается один раз при запуске сервера (unlocks: 'avatar:queen_hearts'); исходное фото сохраняется рядом (.orig).
import fs from 'node:fs';
import path from 'node:path';
// sharp есть только при разработке (в образе игры его нет) — подгружается по требованию.
const loadSharp = () => import('sharp').then(m => m.default, () => null);
import crypto from 'node:crypto';
import { users, unlocks, db } from './db.js';
import { AVATAR_DIR } from './avatars.js';

const S = 384;
const setAvatar = db.prepare('UPDATE users SET avatar = ? WHERE id = ?');

/** Рамка червовой дамы: красное поле, золотая корона и кольцо, индексы «Д♥». Лицо — в верхней части (на столе карта зеркалится). */
function frameSvg(withFace) {
  const hearts = [[40, 300], [344, 300], [70, 350], [314, 350], [192, 362]].map(([x, y]) =>
    `<text x="${x}" y="${y}" font-size="34" text-anchor="middle" fill="#f6d27a" opacity=".9">♥</text>`).join('');
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}">
    <defs><radialGradient id="g" cx="50%" cy="40%" r="70%"><stop offset="0" stop-color="#c8263a"/><stop offset="1" stop-color="#5e0b18"/></radialGradient></defs>
    ${withFace ? '' : `<rect width="${S}" height="${S}" fill="url(#g)"/>`}
    <circle cx="192" cy="170" r="122" fill="none" stroke="#f6d27a" stroke-width="10"/>
    <circle cx="192" cy="170" r="131" fill="none" stroke="#8a5a12" stroke-width="3"/>
    <path d="M132 58 L148 18 L170 46 L192 8 L214 46 L236 18 L252 58 Z" fill="#f6d27a" stroke="#8a5a12" stroke-width="3"/>
    <circle cx="192" cy="10" r="7" fill="#e23b4e"/><circle cx="148" cy="20" r="5" fill="#e23b4e"/><circle cx="236" cy="20" r="5" fill="#e23b4e"/>
    <text x="22" y="58" font-family="Georgia,serif" font-size="52" font-weight="700" fill="#fff4d6">Д</text>
    <text x="34" y="98" font-size="40" fill="#fff4d6" text-anchor="middle" dx="6">♥</text>
    ${hearts}
  </svg>`);
}

async function makeQueen(user) {
  const sharp = await loadSharp();
  if (!sharp) return;
  const v = user.avatar || '';
  const ext = v.startsWith('p:') ? v.split(':')[1] : null;
  const photo = ext && path.join(AVATAR_DIR, `${user.id}.${ext}`);
  const bg = await sharp(frameSvg(false)).png().toBuffer();
  const layers = [];
  if (photo && fs.existsSync(photo)) {
    fs.copyFileSync(photo, path.join(AVATAR_DIR, `${user.id}.orig.${ext}`));
    const d = 236;
    const mask = Buffer.from(`<svg width="${d}" height="${d}"><circle cx="${d / 2}" cy="${d / 2}" r="${d / 2}" fill="#fff"/></svg>`);
    const face = await sharp(photo).resize(d, d, { fit: 'cover', position: 'attention' }).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
    layers.push({ input: face, left: 192 - d / 2, top: 170 - d / 2 });
  } else {
    // Фото нет — пока сама червовая дама из колоды; когда появится фото, можно перевыпустить.
    const card = path.resolve('public/decks/russian/QH.webp');
    if (fs.existsSync(card)) {
      const d = 236;
      const mask = Buffer.from(`<svg width="${d}" height="${d}"><circle cx="${d / 2}" cy="${d / 2}" r="${d / 2}" fill="#fff"/></svg>`);
      const face = await sharp(card).extract({ left: 90, top: 60, width: 270, height: 270 }).resize(d, d).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
      layers.push({ input: face, left: 192 - d / 2, top: 170 - d / 2 });
    }
  }
  layers.push({ input: frameSvg(true) });
  for (const e of ['webp', 'jpg']) if (e !== 'webp' || !photo) fs.rmSync(path.join(AVATAR_DIR, `${user.id}.${e}`), { force: true });
  await sharp(bg).composite(layers).webp({ quality: 88 }).toFile(path.join(AVATAR_DIR, `${user.id}.webp.tmp`));
  fs.renameSync(path.join(AVATAR_DIR, `${user.id}.webp.tmp`), path.join(AVATAR_DIR, `${user.id}.webp`));
  if (ext === 'jpg') fs.rmSync(photo, { force: true });
  setAvatar.run(`p:webp:${Date.now().toString(36)}`, user.id);
}

export const QUEEN_GRANTS = ['edelmannnn'];
export async function applyQueenAvatars(forget = () => {}) {
  for (const login of QUEEN_GRANTS) {
    const u = users.byLogin(login);
    if (!u || unlocks.list(u.id).some(x => x.item === 'avatar:queen_hearts')) continue;
    // Отметка — до работы с картинкой: если что-то упадёт, повторять при каждом запуске не будем.
    unlocks.add(u.id, 'avatar:queen_hearts');
    try { await makeQueen(u); forget(u.id); }
    catch (e) { console.error('Аватарка «Червовая дама» не сделана:', e.message); }
  }
}

// Готовые аватарки от создателя (server/special/<логин>.webp) — уже в форме карты, показываются целиком.
const CUSTOM = { edelmannnn: 'edelmannnn.webp' };
export async function applyCustomAvatars(forget = () => {}) {
  for (const [login, file] of Object.entries(CUSTOM)) {
    const u = users.byLogin(login);
    const src = new URL('./special/' + file, import.meta.url);
    if (!u || !fs.existsSync(src)) continue;
    const buf = fs.readFileSync(src);
    const key = 'avatar:custom:' + crypto.createHash('sha1').update(buf).digest('hex').slice(0, 10);
    if (unlocks.list(u.id).some(x => x.item === key)) continue;
    unlocks.add(u.id, key);
    try {
      const v = u.avatar || '';
      if (v.startsWith('p:')) { const ext = v.split(':')[1]; const own = path.join(AVATAR_DIR, `${u.id}.${ext}`); const keep = path.join(AVATAR_DIR, `${u.id}.orig.${ext}`); if (fs.existsSync(own) && !fs.existsSync(keep)) fs.copyFileSync(own, keep); }
      for (const e of ['webp', 'jpg']) fs.rmSync(path.join(AVATAR_DIR, `${u.id}.${e}`), { force: true });
      fs.writeFileSync(path.join(AVATAR_DIR, `${u.id}.webp`), buf);
      setAvatar.run(`p:webp:${Date.now().toString(36)}`, u.id);
      unlocks.add(u.id, key); unlocks.add(u.id, 'avatar:whole');
      forget(u.id);
    } catch (e) { console.error('Аватарка не поставлена:', e.message); }
  }
}
