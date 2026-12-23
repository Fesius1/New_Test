// Горячая копия базы SQLite (без остановки игры) в $DATA_DIR/backups, хранится 14 дней.
import fs from 'node:fs';
import path from 'node:path';
import { db } from '../server/db.js';
import { config } from '../server/config.js';

const dir = path.join(config.dataDir, 'backups');
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, `1000play-${new Date().toISOString().slice(0, 10)}.sqlite`);
await db.backup(file);
for (const f of fs.readdirSync(dir)) {
  const p = path.join(dir, f);
  if (Date.now() - fs.statSync(p).mtimeMs > 14 * 86400e3) fs.unlinkSync(p);
}
console.log('Копия базы:', file);
