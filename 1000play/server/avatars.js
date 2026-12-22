// Аватарки: своё фото (браузер сам ужимает до 192×192 WebP/JPEG, сервер только проверяет и хранит)
// или аватарка из галереи; часть галереи открывается достижениями. Рисованные аватарки GPT добавятся в
// public/avatars/avatars.json (тот же формат с полем file) — см. docs/avatars-brief.md.
import fs from 'node:fs';
import path from 'node:path';
import { db, unlocks } from './db.js';
import { config } from './config.js';

export const AVATAR_DIR = path.join(config.dataDir, 'avatars');
fs.mkdirSync(AVATAR_DIR, { recursive: true });

const E = (id, emoji, name, achievement) => ({ id, emoji, name, ...(achievement ? { achievement } : {}) });
const EMOJI = [
  E('fox', '🦊', 'Лиса'), E('bear', '🐻', 'Медведь'), E('cat', '🐱', 'Кот'), E('owl', '🦉', 'Сова'),
  E('wolf', '🐺', 'Волк'), E('panda', '🐼', 'Панда'), E('tiger', '🐯', 'Тигр'), E('frog', '🐸', 'Лягушка'),
  E('rabbit', '🐰', 'Заяц'), E('penguin', '🐧', 'Пингвин'), E('hedgehog', '🦔', 'Ёж'), E('raccoon', '🦝', 'Енот'),
  E('puma', '🐕', 'Пума'), E('klaus', '🦮', 'Клаус'), E('roach', '🪳', 'Таракан'),
  E('tea', '☕', 'Чашка чая'), E('cards', '🎴', 'Карты'), E('dice', '🎲', 'Кость'), E('clover', '🍀', 'Клевер'),
  // За достижения
  E('crown', '👑', 'Корона', 'wins_10'), E('joker', '🃏', 'Джокер', 'first_joker'), E('bridge', '🌉', 'Мост', 'bridge_master'),
  E('phoenix', '🔥', 'Пламя феникса', 'phoenix'), E('lightning', '⚡', 'Молния', 'blitz'), E('dragon', '🐉', 'Дракон', 'bridge_dragon'),
  E('target', '🎯', 'В яблочко', 'exact_1000'), E('rocket', '🚀', 'Ракета', 'overshoot'), E('diamond', '💎', 'Бриллиант', 'wins_50'),
  E('trophy', '🏆', 'Кубок', 'wins_100'), E('circus', '🎪', 'Цирк', 'circus'), E('moon', '🌙', 'Луна', 'night_owl'),
  E('snake', '🐍', 'Змей', 'seq_20'), E('magic', '🎩', 'Цилиндр', 'illusionist'),
];
const listFile = new URL('../public/avatars/avatars.json', import.meta.url);
const ART = fs.existsSync(listFile) ? JSON.parse(fs.readFileSync(listFile, 'utf8')) : [];
// Нарисованная аватарка с тем же id заменяет эмодзи (условие открытия остаётся прежним).
export const GALLERY = [
  ...EMOJI.map(e => ({ ...e, ...ART.find(a => a.id === e.id) })),
  ...ART.filter(a => !EMOJI.some(e => e.id === a.id)),
];
const BY_ID = new Map(GALLERY.map(a => [a.id, a]));

/** Галерея для профиля: что открыто. */
export function gallery(userId) {
  const has = new Set(unlocks.list(userId).map(u => u.item));
  return GALLERY.map(a => ({ ...a, unlocked: !a.achievement || has.has('ach:' + a.achievement) }));
}

/** Как показывать аватарку: { url } для картинки, { emoji } для эмодзи, null — буква имени. */
export function avatarOf(user) {
  const v = user?.avatar;
  if (!v) return null;
  if (v.startsWith('p:')) { const [, ext, ver] = v.split(':'); return { url: `/avatars/u/${user.id}.${ext}?v=${ver}` }; }
  if (v.startsWith('g:')) {
    const a = BY_ID.get(v.slice(2));
    if (!a) return null;
    return a.file ? { url: `/avatars/${a.file}` } : { emoji: a.emoji };
  }
  return null;
}

export class AvatarError extends Error {}
const fail = m => { throw new AvatarError(m); };
const setStmt = db.prepare('UPDATE users SET avatar = ? WHERE id = ?');

function dropPhoto(userId) {
  for (const ext of ['webp', 'jpg']) fs.rmSync(path.join(AVATAR_DIR, `${userId}.${ext}`), { force: true });
}

/** Выбор из галереи ('none' — убрать аватарку). */
export function chooseAvatar(userId, id) {
  if (id === 'none') { dropPhoto(userId); setStmt.run(null, userId); return; }
  const a = gallery(userId).find(x => x.id === id) || fail('Нет такой аватарки');
  if (!a.unlocked) fail('Эта аватарка ещё не открыта');
  dropPhoto(userId);
  setStmt.run('g:' + id, userId);
}

export const PHOTO_MAX = 60 * 1024;
/** Фото: data URL от браузера. Проверяются тип по сигнатуре файла и размер. */
export function savePhoto(userId, dataUrl) {
  const m = /^data:image\/(webp|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl ?? ''));
  if (!m) fail('Нужна картинка WebP или JPEG');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > PHOTO_MAX) fail('Фото слишком большое');
  const webp = buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
  const jpeg = buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (!(m[1] === 'webp' ? webp : jpeg)) fail('Файл не похож на картинку');
  const ext = webp ? 'webp' : 'jpg';
  dropPhoto(userId);
  unlocks.remove(userId, 'avatar:whole'); // своё новое фото показывается как обычно (зеркально)
  fs.writeFileSync(path.join(AVATAR_DIR, `${userId}.${ext}`), buf);
  setStmt.run(`p:${ext}:${Date.now().toString(36)}`, userId);
}

/** Модерация (God Eye): убрать фото. */
export function resetAvatar(userId) { dropPhoto(userId); setStmt.run(null, userId); }
