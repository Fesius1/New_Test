// Аватарка с венком живых медалей и витрина из трёх достижений.
import { artFor } from '/shared/mascot.js';
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const COLORS = ['#e3b341', '#c4ccd8', '#c07a43'];
const PLACE = ['золото', 'серебро', 'бронза'];
let ranks = new Set(), mascots = new Set();
/** Какие нашивки званий и талисманы по ступеням уже нарисованы. */
export const setArt = art => { ranks = new Set(art?.ranks || []); mascots = new Set(art?.mascots || []); };
const RAR = { common: 'обычное', rare: 'редкое', epic: 'эпическое', legendary: 'легендарное' };

/** Венок: кольцо из сегментов по медалям (сначала золото), без медалей — тонкое нейтральное кольцо. */
function ring(f) {
  if (f?.creator) return 'conic-gradient(#e3b341 0 25%, #3a5fc8 0 50%, #e3b341 0 75%, #3a5fc8 0)';
  const m = [...(f?.medals || [])].sort((a, b) => a.place - b.place);
  if (!m.length) return 'none';
  const step = 100 / m.length;
  return `conic-gradient(${m.map((x, i) => `${COLORS[x.place]} ${i * step}% ${(i + 1) * step}%`).join(', ')})`;
}

export function avatarHtml(name, f, size = 'm') {
  const medals = f?.medals || [];
  const title = [f?.subtitle ? `«${f.subtitle}»` : '', f?.level ? `Уровень ${f.level} · ${f.title}` : '', f?.creator ? 'Создатель Тысячи' : '', ...medals.map(m => `${PLACE[m.place]}: ${m.name}`)].filter(Boolean).join('\n');
  const a = f?.avatar;
  const inner = a?.url ? `<img src="${esc(a.url)}" alt="">` : a?.emoji ? `<span class="emo">${esc(a.emoji)}</span>` : esc((String(name).trim()[0] || '?').toUpperCase());
  return `<span class="ava ava-${size}${medals.length || f?.creator ? ' has-ring' : ''}" style="--ring:${ring(f)}" title="${esc(title)}">${inner}</span>`;
}

export function showcaseHtml(f) {
  if (!f?.show?.length) return '';
  return `<span class="showcase">${f.show.map(a => (a.badge
    ? `<img src="/badges/${esc(a.id)}.webp" alt="" title="${esc(a.name)} (${RAR[a.rarity]})">`
    : `<span class="sdot r-${a.rarity}" title="${esc(a.name)} (${RAR[a.rarity]})"></span>`)).join('')}</span>`;
}

/** Талисман: картинка ступени в оправе уровня со звёздами. size: 's' (у имени) или 'l' (профиль, галерея уровней). */
export function petHtml(m, size = 's', locked = false) {
  const src = artFor(m.id, m.level, mascots);
  const stars = '★'.repeat(m.stars);
  return `<span class="pet pet-${size} tier-${m.tier}${locked ? ' locked' : ''}" title="Талисман · уровень ${m.level} · ${esc(m.stageName)} · ${esc(m.tierName)}">
    <img src="${esc(src)}" alt=""><b class="pet-lvl">${m.level}</b>${size === 'l' ? `<i class="pet-stars">${stars}</i>` : ''}</span>`;
}

/** Звание раскрывается по нажатию: путь всех 30 уровней. */
const rankData = f => `role="button" data-rank="${f.level}" data-xp="${f.xp ?? ''}" data-games="${f.games ?? ''}"`;
/** Нашивка звания уровня L (или null, если ещё не нарисована). */
export const rankSrc = L => (ranks.has(`rank-${String(L).padStart(2, '0')}`) ? `/ranks/rank-${String(L).padStart(2, '0')}.webp` : null);

/** Имя с аватаркой и витриной одной строкой. */
export function playerHtml(name, f, size = 'm') {
  const rk = f?.level ? `rank-${String(f.level).padStart(2, '0')}` : '';
  const lvl = !f?.level ? '' : ranks.has(rk)
    ? `<img class="lvl-img" src="/ranks/${rk}.webp" alt="Уровень ${f.level}" title="Уровень ${f.level} · ${esc(f.title)} — нажмите, чтобы увидеть путь" ${rankData(f)}>`
    : `<span class="lvl" title="${esc(f.title)} — нажмите, чтобы увидеть путь" ${rankData(f)}>${f.level}</span>`;
  const sub = f?.subtitle && size !== 's' ? `<small class="subtitle">${esc(f.subtitle)}</small>` : '';
  const m = f?.mascot;
  const pet = m ? petHtml(m).replace('<span class="pet ', `<span data-pet="${esc(m.id)}" data-pet-level="${m.level}" role="button" class="pet `) : '';
  return `<span class="player">${avatarHtml(name, f, size)}<span class="pname">${esc(name)}${sub}</span>${lvl}${pet}${showcaseHtml(f)}</span>`;
}
