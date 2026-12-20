// Страна по IP (офлайн-база DB-IP Country Lite в формате MMDB, обновляется `npm run geo-update`).
import fs from 'node:fs';
import maxmind from 'maxmind';
import { config } from './config.js';

// Регионы с собственными рубашками; для остальных стран — «Путешественник» (region:*).
export const REGIONS = ['RU', 'TH', 'AE', 'TR', 'KZ', 'GE', 'AM', 'UZ', 'BY', 'CN'];

let reader = null;
export async function initGeo() {
  if (!fs.existsSync(config.geoDb)) {
    console.warn(`[geo] база ${config.geoDb} не найдена — региональные рубашки отключены (npm run geo-update)`);
    return;
  }
  reader = await maxmind.open(config.geoDb);
}

export function countryOf(ip) {
  if (!reader || !ip) return null;
  const clean = ip.replace(/^::ffff:/, '');
  if (!maxmind.validate(clean)) return null;
  return reader.get(clean)?.country?.iso_code || null;
}

export const regionUnlock = country => (country ? `region:${REGIONS.includes(country) ? country : '*'}` : null);
