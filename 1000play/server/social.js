// Семья и общение: подарки друг другу (фишки с открыткой) и семейное древо (кто кого пригласил).
import { db, users } from './db.js';
import { chipsOf, addChips } from './watch.js';
import { areFriends } from './friends.js';

db.exec(`
CREATE TABLE IF NOT EXISTS gifts (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  from_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chips   INTEGER NOT NULL,
  text    TEXT NOT NULL,
  at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS gifts_to ON gifts(to_id, at);
`);
{
  const cols = new Set(db.prepare('PRAGMA table_info(users)').all().map(c => c.name));
  if (!cols.has('invited_by')) db.exec('ALTER TABLE users ADD COLUMN invited_by INTEGER REFERENCES users(id) ON DELETE SET NULL');
}
const q = {
  add: db.prepare('INSERT INTO gifts (from_id, to_id, chips, text, at) VALUES (?, ?, ?, ?, ?)'),
  sentToday: db.prepare('SELECT COALESCE(SUM(chips), 0) AS s FROM gifts WHERE from_id = ? AND at > ?'),
  mine: db.prepare('SELECT g.*, u.login AS from_login FROM gifts g JOIN users u ON u.id = g.from_id WHERE g.to_id = ? ORDER BY g.at DESC LIMIT 30'),
  setInviter: db.prepare('UPDATE users SET invited_by = ? WHERE id = ?'),
  tree: db.prepare('SELECT id, login, invited_by, created_at FROM users WHERE banned = 0 ORDER BY created_at'),
};

export class SocialError extends Error {}
const fail = m => { throw new SocialError(m); };
export const GIFT_DAY_LIMIT = 1000;

/** Подарок другу: фишки (10–500) и пожелание. В день можно подарить не больше 1000 фишек. */
export function sendGift(fromId, toId, chips, text) {
  chips = Math.floor(Number(chips));
  text = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 140);
  if (fromId === toId) fail('Себе дарить нельзя');
  if (!areFriends(fromId, toId)) fail('Дарить можно только друзьям');
  if (!(chips >= 10 && chips <= 500)) fail('Подарок — от 10 до 500 фишек');
  if (chipsOf(fromId) < chips) fail('Не хватает фишек');
  if (q.sentToday.get(fromId, Date.now() - 864e5).s + chips > GIFT_DAY_LIMIT) fail(`За сутки можно подарить не больше ${GIFT_DAY_LIMIT} фишек`);
  db.transaction(() => { addChips(fromId, -chips); addChips(toId, chips); q.add.run(fromId, toId, chips, text, Date.now()); })();
  return { chips, text };
}
export const giftsOf = userId => q.mine.all(userId).map(g => ({ from: g.from_login, chips: g.chips, text: g.text, at: g.at }));

/** Кто меня пригласил: любой игрок, кроме себя и своих «потомков» (чтобы древо не замкнулось в кольцо). */
export function setInviter(userId, inviterLogin) {
  if (!inviterLogin) { q.setInviter.run(null, userId); return null; }
  const inv = users.byLogin(String(inviterLogin)) || fail('Такого игрока нет');
  if (inv.id === userId) fail('Себя выбрать нельзя');
  const parent = new Map(q.tree.all().map(u => [u.id, u.invited_by]));
  for (let p = inv.id, n = 0; p && n < 1000; p = parent.get(p), n++) if (p === userId) fail('Получится кольцо: этот игрок пришёл по вашему приглашению');
  q.setInviter.run(inv.id, userId);
  return inv.login;
}
/** Семейное древо: все игроки и кто кого пригласил. */
export const familyTree = () => q.tree.all().map(u => ({ id: u.id, login: u.login, parent: u.invited_by, since: u.created_at }));
