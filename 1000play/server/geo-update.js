// Скачивает свежую базу DB-IP Country Lite (CC BY 4.0, https://db-ip.com) в data/country.mmdb.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { config } from './config.js';

async function fetchMonth(date) {
  const ym = date.toISOString().slice(0, 7);
  const url = `https://download.db-ip.com/free/dbip-country-lite-${ym}.mmdb.gz`;
  const res = await fetch(url);
  return res.ok ? res : null;
}

const now = new Date();
const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
const res = (await fetchMonth(now)) || (await fetchMonth(prev));
if (!res) { console.error('Не удалось скачать базу DB-IP'); process.exit(1); }

fs.mkdirSync(path.dirname(config.geoDb), { recursive: true });
const tmp = config.geoDb + '.tmp';
await pipeline(Readable.fromWeb(res.body), zlib.createGunzip(), fs.createWriteStream(tmp));
fs.renameSync(tmp, config.geoDb);
console.log('База стран обновлена:', config.geoDb);
