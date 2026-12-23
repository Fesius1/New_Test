// «Витрина» игрока рядом с его именем: живые медали (венок вокруг аватарки) и до трёх достижений —
// выбранных в профиле или, по умолчанию, самых редких из полученных.
import fs from 'node:fs';
import { unlocks, users, stats } from './db.js';
import { xpOf, levelOf } from '../shared/levels.js';
import { ACHIEVEMENTS } from './achievements.js';
import { myMedals } from './medals.js';
import { isAdmin } from './auth.js';
import { avatarOf } from './avatars.js';
import { leagueOf } from './compete.js';
import { mascotOf } from './collect.js';
import { moscow } from './achievements.js';
import { dayStreak } from './history.js';

const BY_ID = new Map(ACHIEVEMENTS.map(a => [a.id, a]));
const RANK = { legendary: 0, epic: 1, rare: 2, common: 3 };
const badgesDir = new URL('../public/badges/', import.meta.url);
const badges = () => new Set(fs.readdirSync(badgesDir).map(f => f.replace(/\.webp$/, '')));
let BADGES = badges();
export const SHOWCASE_MAX = 3;

const cache = new Map(); // userId → { at, value }
const TTL = 15e3;
export const forgetFlair = userId => cache.delete(userId);

export function flairOf(userId) {
  const hit = cache.get(userId);
  if (hit && Date.now() - hit.at < TTL) return hit.value;
  const user = users.byId(userId);
  if (!user) return null;
  const own = unlocks.list(userId).filter(u => u.item.startsWith('ach:')).map(u => ({ id: u.item.slice(4), at: u.at })).filter(o => BY_ID.has(o.id));
  const has = new Set(own.map(o => o.id));
  let show = (users.settings(user).showcase || []).filter(id => has.has(id)).slice(0, SHOWCASE_MAX);
  if (!show.length) {
    show = own.sort((x, y) => RANK[BY_ID.get(x.id).rarity] - RANK[BY_ID.get(y.id).rarity] || y.at - x.at).slice(0, SHOWCASE_MAX).map(o => o.id);
  }
  const lv = levelOf(xpOf(stats.get(userId), own.map(o => BY_ID.get(o.id).rarity)));
  const chosen = users.settings(user).subtitle;
  const streak = dayStreak(userId);
  const medals = myMedals(userId);
  const league = user.elo_games > 0 ? leagueOf(user.elo).id : null;
  const wreaths = wreathsFor({ creator: isAdmin(user), medals, league, level: lv.level });
  const pick = users.settings(user).wreath;
  const value = {
    creator: isAdmin(user),
    avatar: avatarOf(user), wholeAva: String(user.avatar || '').startsWith('p:') && unlocks.list(userId).some(x => x.item === 'avatar:whole'),
    mascot: mascotOf(user),
    league: user.elo_games > 0 ? leagueOf(user.elo).id : null,
    elo: user.elo_games > 0 ? user.elo : null,
    ...lv,
    games: Number(stats.get(userId)?.games) || 0, // для оценки «сколько партий до звания» по личному темпу
    // Титул под ником: выбранное достижение или звание по уровню.
    subtitle: chosen === 'creator' && isAdmin(user) ? 'Создатель Тысячи' : String(chosen).startsWith('title:') && SPECIAL_TITLES[chosen.slice(6)] && unlocks.list(userId).some(x => x.item === chosen) ? SPECIAL_TITLES[chosen.slice(6)] : has.has(chosen) ? BY_ID.get(chosen).name : lv.title,
    medals: medals.map(m => ({ place: m.place, name: m.name })),
    // Венок над карточкой: выбранный из открытых, по умолчанию самый почётный; 'none' — без венка.
    wreath: pick === 'none' ? null : wreaths.includes(pick) ? pick : wreaths[0] || null,
    wreaths,
    // День рождения сегодня — на карточке тортик (дата хранится без года).
    bday: users.settings(user).birthday === moscow().day.slice(5),
    // Серия дней игры подряд и рамка карточки за неё: 7 дней — бронза, 30 — серебро, 100 — золото.
    streak, frame: streak >= 100 ? 'gold' : streak >= 30 ? 'silver' : streak >= 7 ? 'bronze' : null,
    show: show.map(id => { const a = BY_ID.get(id); return { id, name: a.name, rarity: a.rarity, badge: BADGES.has(id) }; }),
  };
  cache.set(userId, { at: Date.now(), value });
  return value;
}

/** Венки над карточкой игрока и за что они открываются (порядок — от самого почётного). */
export const WREATHS = {
  creator: 'Венок создателя', gold: 'Золотой — держать золотую живую медаль', diamond: 'Алмазный — алмазная лига',
  silver: 'Серебряный — серебряная живая медаль', platinum: 'Платиновый — платиновая лига',
  bronze: 'Бронзовый — бронзовая живая медаль', laurel: 'Лавровый — 10-й уровень',
};
export function wreathsFor({ creator, medals = [], league, level }) {
  const places = new Set(medals.map(m => m.place));
  const ok = { creator, gold: places.has(0), diamond: league === 'diamond', silver: places.has(1), platinum: league === 'platinum', bronze: places.has(2), laurel: level >= 10 };
  return Object.keys(WREATHS).filter(k => ok[k]);
}
export const cleanWreath = (userId, id) => (id === 'none' ? 'none' : (flairOf(userId)?.wreaths || []).includes(id) ? id : null);

/** Особые титулы — выдаёт создатель (unlocks: 'title:<id>'). */
export const SPECIAL_TITLES = { beastmaster: 'Повелитель зверей', dragonmother: 'Мать драконов', dama: 'Дама' };
/** Кому какой особый титул выдан (применяется при запуске сервера, повторно ничего не делает). */
export const TITLE_GRANTS = [{ login: 'edelmannnn', title: 'beastmaster' }, { login: 'olgastik', title: 'dragonmother' }, { login: 'edelmannnn', title: 'dama' }];
export function applyTitleGrants() {
  for (const g of TITLE_GRANTS) {
    const u = users.byLogin(g.login);
    if (!u || !unlocks.add(u.id, 'title:' + g.title)) continue;
    users.saveSettings(u.id, { ...users.settings(u), subtitle: 'title:' + g.title }); // сразу под ником
    forgetFlair(u.id);
  }
}
export const specialTitlesOf = userId => unlocks.list(userId).filter(x => x.item.startsWith('title:') && SPECIAL_TITLES[x.item.slice(6)]).map(x => ({ id: x.item, name: SPECIAL_TITLES[x.item.slice(6)] }));

/** Титул под ником: 'rank' (звание), 'creator' (только автору) или id полученного достижения. */
export function cleanSubtitle(user, id) {
  if (id === 'rank' || (id === 'creator' && isAdmin(user))) return id;
  if (id.startsWith('title:')) return specialTitlesOf(user.id).some(t => t.id === id) ? id : null;
  return BY_ID.has(id) && unlocks.list(user.id).some(u => u.item === 'ach:' + id) ? id : null;
}

/** Проверка выбора витрины из профиля: только полученные достижения, не больше трёх. */
export function cleanShowcase(userId, list) {
  if (!Array.isArray(list)) return null;
  const has = new Set(unlocks.list(userId).map(u => u.item));
  return [...new Set(list.map(String))].filter(id => BY_ID.has(id) && has.has('ach:' + id)).slice(0, SHOWCASE_MAX);
}
