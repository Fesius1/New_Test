// Аватарка с венком живых медалей и витрина из трёх достижений.
import { artFor } from '/shared/mascot.js';
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const COLORS = ['#e3b341', '#c4ccd8', '#c07a43'];
const PLACE = ['золото', 'серебро', 'бронза'];
let ranks = new Set(), mascots = new Set(), bots = new Set(), goldTicket = false;
/** Какие нашивки званий и талисманы по ступеням уже нарисованы. */
export const setArt = art => { ranks = new Set(art?.ranks || []); mascots = new Set(art?.mascots || []); bots = new Set(art?.bots || []); goldTicket = !!art?.goldTicket; };
/** «Золотой билет» — рубашка колоды, когда сверху золотая карта (если нарисована). */
export const goldTicketUrl = () => (goldTicket ? '/backs/gold-ticket.webp' : null);
/** Аватарка персонажа-бота (если нарисована) — в том же формате карты, что и у людей. */
export const botFlair = persona => (persona && bots.has(persona) ? { bot: true, avatar: { url: `/bots/${persona}.webp` } } : null);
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

/** Заглушка, пока зверь не нарисован: эмодзи на цветном круге (Пума — чёрная, Клаус — золотистый). */
const PET_EMOJI = { puma: ['🐕', '#2b2b2b'], klaus: ['🦮', '#c8902e'], snake: ['🐍', '#1e6b4a'], roach: ['🪳', '#5a3a1e'], fox: ['🦊', '#1e6b4a'], bear: ['🐻', '#6b1e1e'], cat: ['🐱', '#1f3f8f'], owl: ['🦉', '#1b2a4a'], panda: ['🐼', '#1e6b4a'], hedgehog: ['🦔', '#8a6a1e'] };
export const petFallback = id => {
  const [e, bg] = PET_EMOJI[id] || ['🐾', '#333'];
  return 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="${bg}"/><text x="50" y="66" font-size="58" text-anchor="middle">${e}</text></svg>`);
};
export const petImgError = id => `onerror="this.onerror=null;this.src='${petFallback(id)}'"`;

/** Талисман: картинка ступени в оправе уровня со звёздами. size: 's' (у имени) или 'l' (профиль, галерея уровней). */
export function petHtml(m, size = 's', locked = false) {
  const src = artFor(m.id, m.level, mascots);
  const stars = '★'.repeat(m.stars);
  return `<span class="pet pet-${size} tier-${m.tier}${locked ? ' locked' : ''}" title="Талисман · уровень ${m.level} · ${esc(m.stageName)} · ${esc(m.tierName)}">
    <img src="${esc(src)}" alt="" ${petImgError(m.id)}><b class="pet-lvl">${m.level}</b>${size === 'l' ? `<i class="pet-stars">${stars}</i>` : ''}</span>`;
}

/** Грустный питомец для экрана «связь потеряна»: своя грустная картинка (<зверь>-sad) или текущая — с грустной подачей. */
export const sadPet = m => (mascots.has(`${m.id}-sad`) ? { src: `/mascots/${m.id}-sad.webp`, own: true } : { src: artFor(m.id, m.level, mascots), own: false });

/** Звание раскрывается по нажатию: путь всех 30 уровней. */
const rankData = f => `role="button" data-rank="${f.level}" data-xp="${f.xp ?? ''}" data-games="${f.games ?? ''}"`;
/** Нашивка звания уровня L (или null, если ещё не нарисована). */
export const rankSrc = L => (ranks.has(`rank-${String(L).padStart(2, '0')}`) ? `/ranks/rank-${String(L).padStart(2, '0')}.webp` : null);

/** Венок: две лавровые ветви дугой над карточкой. Цвет — по виду венка. */
const WREATH_COLORS = {
  creator: ['#e3b341', '#3a5fc8'], gold: ['#f0c75a', '#b8892a'], silver: ['#e4e9f0', '#98a3b3'], bronze: ['#d99a62', '#8f5a2c'],
  diamond: ['#b8f1ff', '#58b9d6'], platinum: ['#eef3f7', '#a9b8c4'], laurel: ['#7fcf83', '#3f8f4a'],
};
const LEAVES = (() => {
  // Левая ветвь: от низа левого края вверх к макушке; правая — зеркало. Листья крупные, попарно по обе стороны стебля.
  const out = [];
  const P = t => { const a = Math.PI * (1 - t / 2); return [50 + 44 * Math.cos(a), 62 - 56 * Math.sin(a)]; }; // дуга полуэллипса
  for (let i = 0; i < 8; i++) {
    const t = 0.08 + i * 0.12;
    const [x, y] = P(t), [x2, y2] = P(t + 0.01);
    const ang = (Math.atan2(y2 - y, x2 - x) * 180) / Math.PI;
    out.push([x, y, ang - 38, 0], [x, y, ang + 38, 1]);
  }
  return out;
})();
export function wreathSvg(kind) {
  const c = WREATH_COLORS[kind];
  if (!c) return '';
  const leaf = ([x, y, a, alt], m) => {
    const cx = m ? 100 - x : x, ang = m ? 180 - a : a;
    return `<ellipse cx="${(cx + 5 * Math.cos((ang * Math.PI) / 180)).toFixed(1)}" cy="${(y + 5 * Math.sin((ang * Math.PI) / 180)).toFixed(1)}" rx="6.5" ry="2.6" transform="rotate(${ang.toFixed(0)} ${(cx + 5 * Math.cos((ang * Math.PI) / 180)).toFixed(1)} ${(y + 5 * Math.sin((ang * Math.PI) / 180)).toFixed(1)})" fill="${alt ? c[1] : c[0]}" stroke="rgba(0,0,0,.25)" stroke-width=".4"/>`;
  };
  return `<svg class="wreath w-${kind}" viewBox="0 0 100 64" aria-hidden="true">
    <path d="M6 62 A 44 56 0 0 1 47 6 M94 62 A 44 56 0 0 0 53 6" fill="none" stroke="${c[1]}" stroke-width="1.6"/>
    ${LEAVES.map(l => leaf(l, false) + leaf(l, true)).join('')}<circle cx="50" cy="6" r="3" fill="${c[0]}" stroke="${c[1]}" stroke-width=".8"/></svg>`;
}

/** Аватарка в форме карты: верхняя половина и её зеркальная копия внизу, как у фигур.
 *  Создатель — исключение: его картинка уже карта, она показывается целиком. В углу — нашивка звания. */
export function avaCardHtml(name, f, size = 's') {
  const a = f?.avatar;
  const face = a?.url ? `<img src="${esc(a.url)}" alt="">` : a?.emoji ? `<span class="emo">${esc(a.emoji)}</span>` : `<span class="ltr">${esc((String(name).trim()[0] || '?').toUpperCase())}</span>`;
  const body = (f?.creator || f?.wholeAva) && a?.url ? `<span class="ac-whole">${face}</span>` : `<span class="ac-half">${face}</span><span class="ac-half ac-flip">${face}</span>`;
  const src = f?.level ? rankSrc(f.level) : null;
  const lvl = !f?.level ? '' : src
    ? `<img class="ac-rank" src="${src}" alt="Уровень ${f.level}" title="Уровень ${f.level} · ${esc(f.title)} — нажмите, чтобы увидеть путь" ${rankData(f)}>`
    : `<span class="ac-rank lvl" title="${esc(f.title)}" ${rankData(f)}>${f.level}</span>`;
  const cake = f?.bday ? '<span class="ac-bday" title="Сегодня день рождения!">🎂</span>' : '';
  return `<span class="acard acard-${size}${f?.frame ? ` frame-${f.frame}` : ''}"${f?.streak >= 7 ? ` title="${f.streak} дней игры подряд"` : ''}>${f?.wreath ? wreathSvg(f.wreath) : ''}<span class="ac-face">${body}</span>${lvl}${cake}</span>`;
}
const petBtn = m => petHtml(m).replace('<span class="pet ', `<span data-pet="${esc(m.id)}" data-pet-level="${m.level}" role="button" class="pet `);

/** Большая карточка игрока (профиль): венок, карта-аватарка с уровнем в углу и талисман того же размера рядом, ниже имя, титул и три значка. */
export function playerCardHtml(name, f) {
  const m = f?.mascot;
  return `<div class="pcard">
    <div class="pc-row">${avaCardHtml(name, f, 'l')}${m ? `<span class="pc-pet">${petBtn(m).replace('pet-s', 'pet-xl')}</span>` : ''}</div>
    <b class="pc-name">${esc(name)}</b>${f?.subtitle ? `<small class="pc-title">${esc(f.subtitle)}</small>` : ''}
    ${f?.show?.length ? `<span class="pc-medals">${showcaseHtml(f)}</span>` : ''}</div>`;
}

/** Имя с карточкой-аватаркой, талисманом и витриной одной строкой (списки, места за столом). */
export function playerHtml(name, f, size = 'm') {
  const sub = f?.subtitle && size !== 's' ? `<small class="subtitle">${esc(f.subtitle)}</small>` : '';
  const m = f?.mascot;
  const open = f && !f.bot ? ` data-player="${esc(name)}" role="button" title="Профиль игрока"` : '';
  return `<span class="player player-${size}"${open}>${avaCardHtml(name, f, size)}${m ? petBtn(m) : ''}<span class="pname">${esc(name)}${sub}${showcaseHtml(f)}</span></span>`;
}
