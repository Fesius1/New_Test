// Друзья: заявка → принятие. Дружба взаимная, хранится одной строкой на пару (меньший id первым).
import { db, users } from './db.js';

db.exec(`
CREATE TABLE IF NOT EXISTS friends (
  a      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  b      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  asker  INTEGER NOT NULL,
  status TEXT NOT NULL,            -- 'pending' | 'accepted'
  at     INTEGER NOT NULL,
  PRIMARY KEY (a, b)
);
`);

const pair = (x, y) => (x < y ? [x, y] : [y, x]);
const q = {
  get: db.prepare('SELECT * FROM friends WHERE a = ? AND b = ?'),
  put: db.prepare('INSERT INTO friends (a, b, asker, status, at) VALUES (?, ?, ?, ?, ?)'),
  accept: db.prepare("UPDATE friends SET status = 'accepted', at = ? WHERE a = ? AND b = ?"),
  del: db.prepare('DELETE FROM friends WHERE a = ? AND b = ?'),
  mine: db.prepare(`SELECT f.*, CASE WHEN f.a = @me THEN f.b ELSE f.a END AS other, u.login
    FROM friends f JOIN users u ON u.id = CASE WHEN f.a = @me THEN f.b ELSE f.a END
    WHERE (f.a = @me OR f.b = @me) AND u.banned = 0 ORDER BY u.login_norm`),
  recent: db.prepare(`SELECT u.id, u.login FROM user_opponents o JOIN users u ON u.id = o.opponent_id
    WHERE o.user_id = ? AND u.banned = 0 ORDER BY u.login_norm LIMIT 50`),
};
export const MAX_FRIENDS = 200;

export class FriendError extends Error {}
const fail = m => { throw new FriendError(m); };

/** Список: друзья, входящие и исходящие заявки. */
export function friendsOf(me) {
  return q.mine.all({ me }).map(r => ({
    id: r.other, login: r.login,
    status: r.status === 'accepted' ? 'friend' : r.asker === me ? 'outgoing' : 'incoming',
  }));
}
export const friendIds = me => friendsOf(me).filter(f => f.status === 'friend').map(f => f.id);
export const areFriends = (x, y) => q.get.get(...pair(x, y))?.status === 'accepted';

/** Недавние живые соперники, которых ещё нет в списке. */
export function recentOpponents(me) {
  const known = new Set(friendsOf(me).map(f => f.id));
  return q.recent.all(me).filter(r => !known.has(r.id) && r.id !== me);
}

/** Заявка по логину или id. Встречная заявка сразу превращается в дружбу. Возвращает { other, status }. */
export function request(me, target) {
  const other = typeof target === 'number' ? users.byId(target) : users.byLogin(String(target ?? ''));
  if (!other || other.banned) fail('Такого игрока нет');
  if (other.id === me) fail('Себя добавить нельзя');
  const [a, b] = pair(me, other.id);
  const row = q.get.get(a, b);
  if (row?.status === 'accepted') fail('Вы уже друзья');
  if (row && row.asker === me) fail('Заявка уже отправлена');
  if (row) { q.accept.run(Date.now(), a, b); return { other, status: 'friend' }; }
  if (friendsOf(me).length >= MAX_FRIENDS) fail(`Не больше ${MAX_FRIENDS} друзей и заявок`);
  q.put.run(a, b, me, 'pending', Date.now());
  return { other, status: 'outgoing' };
}

export function accept(me, otherId) {
  const [a, b] = pair(me, otherId);
  const row = q.get.get(a, b);
  if (!row || row.status !== 'pending' || row.asker === me) fail('Нет такой заявки');
  q.accept.run(Date.now(), a, b);
}

/** Отклонить заявку, отозвать свою или удалить из друзей. */
export function remove(me, otherId) {
  const [a, b] = pair(me, otherId);
  if (!q.del.run(a, b).changes) fail('Нет такого друга');
}
