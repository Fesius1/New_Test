// Точка входа клиента: вход, лобби, ожидание, игра, окна профиля и настроек.
import { setCatalog, applySettings, cardEl, backEl } from './cards.js';
import { setSound, soundOn, play, setSoundPack, SOUND_PACKS } from './sound.js';
import { EFFECTS, setEffect, celebrate } from './effects.js';
import { createTable, esc, albumKey } from './table.js';
import { pickBanner } from './banners.js';
import { ask } from './dialog.js';
import { playerHtml, playerCardHtml, setArt, petHtml, rankSrc, petImgError, sadPet } from './flair.js';
import { TITLES, REFS, xpFor, MAX_LEVEL } from '/shared/levels.js';
import * as MS from '/shared/mascot.js';
import { mountReplay } from './replay.js';
import { LESSONS } from './lessons.js';

const $ = id => document.getElementById(id);
const screens = ['scrAuth', 'scrLobby', 'scrWait', 'scrGame'];
const show = id => screens.forEach(s => $(s).classList.toggle('hidden', s !== id));

const app = { profile: null, socket: null, room: null, lobby: [], myGames: [], chatSeen: 0, token: null };

// ---------- Telegram Mini App ----------
// Внутри Telegram: полный экран, без закрытия свайпом (мешает перетаскивать карты), автовход по подписи Telegram.
const tg = window.Telegram?.WebApp?.initData ? window.Telegram.WebApp : null;
if (tg) {
  document.documentElement.classList.add('tg');
  tg.ready();
  tg.expand();
  try { tg.requestFullscreen?.(); } catch { /* старый клиент Telegram */ }
  try { tg.disableVerticalSwipes?.(); } catch { /* старый клиент Telegram */ }
  try { tg.setHeaderColor?.('#14382a'); tg.setBackgroundColor?.('#14382a'); } catch { /* нет поддержки */ }
  tg.enableClosingConfirmation?.();
}

// ---------- служебное ----------
let toastTimer;
function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3500);
}

let noticeTimer;
function notice(html) {
  const el = $('notice');
  el.innerHTML = html;
  el.classList.remove('hidden');
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => el.classList.add('hidden'), 6000);
}

function openModal(html, handlers = {}, name = '') {
  app.modal = name;
  $('modalBody').innerHTML = html;
  $('modal').classList.remove('hidden');
  $('modalBody').scrollTop = 0; $('modal').scrollTop = 0;
  $('modalBody').closest('.modal-box, .modal-card, [class*="modal"]')?.scrollTo?.(0, 0);
  $('modalBody').querySelectorAll('[data-act]').forEach(b => {
    b.onclick = async () => {
      const fn = handlers[b.dataset.act];
      if (fn) await fn(b);
      if (b.dataset.act === 'close' || !b.dataset.keep) closeModal();
    };
  });
}
const closeModal = () => { app.modal = ''; $('modal').classList.add('hidden'); };
$('modal').addEventListener('click', e => { if (e.target === $('modal')) closeModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });

async function api(path, body) {
  const headers = app.token ? { authorization: `Bearer ${app.token}` } : {};
  const res = await fetch(path, body === undefined ? { headers } : {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  return res.json().catch(() => ({ ok: false, error: 'Сервер недоступен' }));
}

const emit = (event, payload = {}) => new Promise(resolve => {
  if (!app.socket?.connected) return resolve({ ok: false, error: 'Нет связи с сервером' });
  app.socket.timeout(10000).emit(event, payload, (err, res) => resolve(err ? { ok: false, error: 'Сервер не ответил' } : res));
});

// ---------- профиль и оформление ----------
/** Крупный режим и атмосфера стола (снег, дождь, камин). «По сезону»: зимой (дек.–фев.) снег, иначе без эффектов. */
function applyLook(s = {}) {
  document.documentElement.classList.toggle('big', !!s.bigMode);
  let kind = s.ambience || 'auto';
  if (kind === 'auto') kind = [11, 0, 1].includes(new Date().getMonth()) ? 'snow' : 'none';
  let el = $('ambience');
  if (!el) { el = document.createElement('div'); el.id = 'ambience'; el.setAttribute('aria-hidden', 'true'); $('scrGame').prepend(el); }
  el.className = 'amb-' + kind;
}

/** Экран потери связи / обновления: вместо джокера грустит питомец игрока (запоминается для следующей загрузки). */
function useSadPet() {
  const m = app.profile?.flair?.mascot;
  if (!m) return;
  const s = sadPet(m);
  try { localStorage.setItem('sadPet', JSON.stringify(s)); } catch {}
  showSadPet(s);
}
function showSadPet(s) {
  const img = $('loading').querySelector('img');
  img.src = s.src;
  $('loading').classList.toggle('sadpet-dim', !s.own);
  $('loading').classList.add('sadpet');
}
try { const s = JSON.parse(localStorage.getItem('sadPet') || 'null'); if (s?.src) showSadPet(s); } catch {}

function setProfile(p) {
  app.profile = p;
  queueMicrotask(useSadPet);
  setCatalog({ decks: p.decks, backs: p.backs, tables: p.tables });
  applySettings(p.settings);
  setSound(p.settings.sound);
  setSoundPack(p.settings.soundPack);
  setEffect(p.settings.effect);
  $('btnSound').classList.toggle('off', !soundOn()); $('btnSound').title = soundOn() ? 'Звук включён' : 'Звук выключен';
  $('godLink').classList.toggle('hidden', !p.user.admin);
  const sel = $('botLevel');
  const saved = Number(localStorage.getItem('botLevel')) || 3;
  showNotices(p.notices);
  renderDaily(p.calendar);
  app.art = p.art;
  setArt(p.art);
  applyLook(p.settings);
  // После 10 партий подсказка платная (20 фишек), создателю — всегда бесплатно.
  $('btnHint').textContent = p.hints === false ? 'Подсказка · 20' : 'Подсказка';
  $('btnHint').title = p.hints === false ? 'Подсказка стоит 20 фишек' : 'Разложить лучшие комбинации из руки';
  $('btnHint').dataset.paid = p.hints === false ? '1' : '';
  renderEvent(p.flair?.bday ? { id: 'bday', name: `С днём рождения, ${p.user.login}!`, text: 'Подарок — 500 фишек, тортик уже на вашей карточке. Сыграйте праздничную партию!' } : p.event);
  $('quickLevel').innerHTML = (p.botLevels || []).map(l => `<option value="${l.level}" ${l.level === (Number(localStorage.getItem('botLevel')) || 3) ? 'selected' : ''}>${l.level}. ${esc(l.name)}</option>`).join('');
  sel.innerHTML = (p.botLevels || []).map(l => `<option value="${l.level}" ${l.level === saved ? 'selected' : ''}>${l.level}. ${esc(l.name)}${l.note ? ` (${esc(l.note)})` : ''}</option>`).join('');
}
const LOCK = '<svg class="ic lock" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';

/** Прогресс к накопительным достижениям (что уже есть из нужного). */
const PROGRESS = {
  wins_5: ['wins', 5], wins_10: ['wins', 10], wins_50: ['wins', 50], wins_100: ['wins', 100], closes_500: ['round_wins', 500],
  kantrame_10: ['kantrame', 10], points_100000: ['points', 100000], streak_5: ['best_streak', 5],
  t_newcomer: ['games', 5], t_carpenter: ['games', 25], t_innkeeper: ['rounds', 100], t_dacha: ['weekend_games', 10],
  t_cabinetmaker: ['play_seconds', 36000, 3600, 'ч'], t_gentleman: ['play_seconds', 180000, 3600, 'ч'], t_marble: ['rounds', 500],
  t_highroller: ['games', 300], t_veteran: ['games', 200], t_tea: ['games', 10],
  illusionist: ['swaps', 10], bridge_keeper: ['bridge_takes', 100], bridge_master: ['bridge_takes', 10],
};

/** Как открыть закрытый стол, рубашку или аватарку: условие и, где можно, сколько уже сделано. */
function howToUnlock(item) {
  const p = app.profile;
  if (item.mascot) return `<b>${esc(item.name)}</b> — рубашка талисмана. Откроется, когда ваш талисман «${esc({ fox: 'Лиса', bear: 'Медведь', cat: 'Кот', owl: 'Сова', panda: 'Панда', hedgehog: 'Ёж', puma: 'Пума', klaus: 'Клаус', snake: 'Змей', roach: 'Таракан' }[item.mascot] || item.mascot)}» дорастёт до 30-го уровня.`;
  if (item.region) return `<b>${esc(item.name)}</b> — региональная рубашка. Откроется сама, когда вы зайдёте в игру из этой страны${item.region === '*' ? ' (любой, кроме вашей обычной)' : ''}.`;
  const a = p.achievements.find(x => x.id === item.achievement);
  if (!a) return 'Пока не открыто.';
  if (a.secret && !a.unlocked) return `<b>${esc(item.name)}</b> откроется за секретное достижение. Условие станет известно, когда вы его получите.`;
  const pr = PROGRESS[a.id];
  let progress = '';
  if (pr) {
    const [k, need, div = 1, unit = ''] = pr;
    const have = Math.min(need, Math.floor(((p.stats || {})[k] || 0) / div) * div);
    progress = `<div class="progress"><span style="width:${Math.round((100 * have) / need)}%"></span></div><span class="small muted">${Math.floor(have / div)} из ${need / div}${unit ? ' ' + unit : ''}</span>`;
  }
  return `<b>${esc(item.name)}</b> откроется за достижение «${esc(a.name)}»<div>${esc(a.desc)}</div>${progress}`;
}

/** Реальная вероятность достижения (симуляция 40 000 партий): за одну партию вдвоём / вчетвером или сколько партий нужно. */
const pct = x => {
  if (x >= 0.995) return 'почти всегда';
  const v = x * 100;
  return (v >= 10 ? v.toFixed(0) : v >= 1 ? v.toFixed(1) : v >= 0.1 ? v.toFixed(2) : v.toFixed(3)).replace('.', ',') + ' %';
};
const nf = n => (n == null ? '—' : n.toLocaleString('ru-RU'));
function oddsHtml(o) {
  if (!o) return '';
  if (o.outside) return `<span class="odds" title="Зависит не от игры, а от: ${esc(o.outside)}">${esc(o.outside)}</span>`;
  if (o.games) {
    const [g2, g4] = o.games;
    return `<span class="odds" title="Сколько партий в среднем нужно сыграть: вдвоём / вчетвером"><b>≈ ${nf(g2)}</b> партий вдвоём<br>${g4 ? `≈ ${nf(g4)} вчетвером` : 'только вдвоём'}</span>`;
  }
  const [a, b] = o.p;
  const z = x => (x ? pct(x) : 'не выпало');
  return `<span class="odds" title="Шанс получить за одну партию (симуляция 40 000 партий): вдвоём / вчетвером"><b>${z(a)}</b> вдвоём<br>${z(b)} вчетвером</span>`;
}

const MEDAL_EMOJI = ['🥇', '🥈', '🥉'];
/** Медаль: нарисованная картинка номинации и металла, если есть, иначе значок-эмодзи. */
const medalIcon = (id, place) => ((app.art?.medals || []).includes(`${id}-${place}`)
  ? `<img class="medal-img" src="/medals/${id}-${place}.webp" alt="${['золото', 'серебро', 'бронза'][place]}">` : MEDAL_EMOJI[place]);
const MEDAL_CLASS = ['gold', 'silver', 'bronze'];
const creatorBadge = () => `<div class="creator"><img src="/badges/creator.webp" alt="" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'creator-mark',textContent:'✒'}))">
  <div><b>Создатель Тысячи</b><div class="small">Эта игра существует, потому что её придумали и построили вы. Единственная в своём роде награда: её нельзя заработать и нельзя отобрать.</div></div></div>`;

/** Непрочитанные уведомления (медали) — по очереди, затем отметка «прочитано». */
function showNotices(list) {
  if (!list?.length) return;
  list.forEach((n, i) => setTimeout(() => notice(esc(n.text)), i * 6500));
  api('/api/notices/seen', { upTo: list[list.length - 1].id });
}
/** Подсказка «как открыть» прямо в открытом окне, над списком. */
function showUnlock(item, anchor) {
  const box = $('unlockHint');
  if (!box) return;
  const list = anchor?.closest('.gallery, .ava-gallery');
  if (list) list.after(box); // подсказка — сразу под списком, где нажали
  box.innerHTML = `${LOCK}<div>${howToUnlock(item)}</div>`;
  box.classList.remove('hidden');
  box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
const levelName = level => app.profile?.botLevels?.find(l => l.level === level)?.name || '';

async function saveSettings(patch) {
  // За чужим столом выбор своей колоды, рубашки или сукна означает «хочу своё оформление».
  const guest = app.room?.style && app.room.hostId !== app.room.me;
  if (guest && ['deck', 'back', 'table'].some(k => k in patch) && !app.profile.settings.ownStyle) patch = { ...patch, ownStyle: true };
  const r = await api('/api/settings', patch);
  if (!r.ok) return toast(r.error);
  app.profile.settings = r.settings;
  app.styleKey = null;
  if (app.room) applyRoomStyle(app.room); else applySettings(r.settings);
  applyLook(r.settings);
  setSound(r.settings.sound);
  setSoundPack(r.settings.soundPack);
  setEffect(r.settings.effect);
  $('btnSound').classList.toggle('off', !soundOn()); $('btnSound').title = soundOn() ? 'Звук включён' : 'Звук выключен';
  table.rerender();
}

const RARITY = { common: 'Common', rare: 'Rare', epic: 'Epic', legendary: 'Legendary' };

const modals = {
  async profile() {
    const r = await api('/api/me');
    if (r.ok && r.user) setProfile(r);
    const p = app.profile;
    const s = p.stats || {};
    const got = p.achievements.filter(a => a.unlocked).length;
    const showcase = p.settings.showcase || [];
    const ach = p.achievements.map(a => {
      const hidden = a.secret && !a.unlocked;
      const icon = a.badge && !hidden ? `<img class="badge" src="/badges/${a.id}.webp" alt="">` : `<span class="dot" title="${RARITY[a.rarity] || ''}"></span>`;
      return `<div class="ach r-${a.rarity || 'common'} ${a.unlocked ? '' : 'locked'}">${icon}
        <div class="grow"><b>${hidden ? '???' : esc(a.name)}</b><div class="small muted">${hidden ? 'Секретное достижение' : esc(a.desc)}</div></div>
        ${oddsHtml(a.odds)}
        ${a.unlocked ? `<button class="ghost pick${showcase.includes(a.id) ? ' on' : ''}" data-pick="${a.id}" title="На витрину рядом с именем (до трёх)">${showcase.includes(a.id) ? '★' : '☆'}</button>` : ''}</div>`;
    }).join('');
    const banner = pickBanner(s);
    const rate = s.games ? Math.round((100 * s.wins) / s.games) : 0;
    const medals = (p.medals || []).map(m => `<div class="medal ${MEDAL_CLASS[m.place]}">${medalIcon(m.id, m.place)} <b>${esc(m.name)}</b> <span class="small muted">${m.value} ${esc(m.unit)}</span></div>`).join('');
    openModal(`${playerCardHtml(p.user.login, p.flair)}
      ${p.flair?.level ? `<div class="level level-open" role="button" data-rank="${p.flair.level}" data-xp="${p.flair.xp}" data-games="${p.flair.games ?? ''}" title="Путь званий">
        ${rankSrc(p.flair.level) ? `<img class="level-img" src="${rankSrc(p.flair.level)}" alt="">` : ''}<div class="grow"><b>Уровень ${p.flair.level}</b> · ${esc(p.flair.title)} <span class="open-path">Путь званий ›</span>
        <div class="xpbar"><span style="width:${p.flair.next ? Math.min(100, Math.round(100 * (p.flair.xp - p.flair.cur) / (p.flair.next - p.flair.cur))) : 100}%"></span></div>
        <span class="small muted">${p.flair.next ? `опыт ${p.flair.xp} из ${p.flair.next} до уровня ${p.flair.level + 1}` : `опыт ${p.flair.xp}: высшее звание`}</span></div></div>` : ''}
      <label class="row small" style="gap:.5rem;margin:-.4rem 0 1rem">Титул под ником
        <select id="subtitleSel"><option value="rank">Звание: ${esc(p.flair?.title || '')}</option>
        ${p.user.creator ? `<option value="creator" ${p.settings.subtitle === 'creator' ? 'selected' : ''}>Создатель Тысячи</option>` : ''}
        ${(p.specialTitles || []).map(t => `<option value="${t.id}" ${p.settings.subtitle === t.id ? 'selected' : ''}>✦ ${esc(t.name)}</option>`).join('')}
        ${p.achievements.filter(a => a.unlocked).map(a => `<option value="${a.id}" ${p.settings.subtitle === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>
      <label class="row small" style="gap:.5rem;margin:-.4rem 0 1rem">День рождения
        <select id="bdDay"><option value="">—</option>${Array.from({ length: 31 }, (_, i) => `<option ${p.settings.birthday?.slice(3) === String(i + 1).padStart(2, '0') ? 'selected' : ''}>${String(i + 1).padStart(2, '0')}</option>`).join('')}</select>
        <select id="bdMonth"><option value="">—</option>${['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'].map((m, i) => `<option value="${String(i + 1).padStart(2, '0')}" ${p.settings.birthday?.slice(0, 2) === String(i + 1).padStart(2, '0') ? 'selected' : ''}>${m}</option>`).join('')}</select>
        <span class="small muted">в этот день — подарок и тортик на карточке</span></label>
      <label class="row small" style="gap:.5rem;margin:-.4rem 0 1rem">Венок над карточкой
        <select id="wreathSel"><option value="none">Без венка</option>
        ${(p.flair?.wreaths || []).map(w => `<option value="${w}" ${p.flair.wreath === w ? 'selected' : ''}>${esc(p.wreathNames?.[w] || w)}</option>`).join('')}</select>
        <span class="small muted">${(p.flair?.wreaths || []).length ? '' : 'Венки открываются за живые медали, лигу и 10-й уровень'}</span></label>
      ${p.user.creator ? creatorBadge() : ''}
      <details class="ava-pick"><summary>Аватарка</summary>
        <div id="unlockHint" class="unlock-hint hidden" role="status"></div>
        <div class="row wrap" style="margin-top:.5rem"><label class="button ghost">Загрузить фото<input type="file" id="avaFile" accept="image/*" hidden></label>
        <button class="ghost" data-ava="none">Без аватарки</button></div>
        <div class="ava-gallery">${(p.avatars || []).map(a => `<button class="ghost${a.unlocked ? '' : ' locked'}${p.user.avatarId === a.id ? ' on' : ''}" data-ava="${a.id}"
          title="${esc(a.name)}${a.unlocked ? '' : ' — откроется за достижение «' + esc(p.achievements.find(x => x.id === a.achievement)?.name || '?') + '»'}">${a.file ? `<img src="/avatars/${esc(a.file)}" alt="">` : esc(a.emoji)}</button>`).join('')}</div>
      </details>
      ${medals ? `<h3>Живые медали</h3><div class="medals">${medals}</div>` : ''}
      ${masteryHtml(s, p.flair)}
      <div class="banner tone-${banner.tone}"><b>${esc(banner.title)}</b><p>${esc(banner.text)}</p>
        ${s.games ? `<span class="small muted">Побед: ${rate} % (${s.wins} из ${s.games})</span>` : ''}</div>
      <div class="stats">
        <div><b>${s.games ?? 0}</b>партий</div><div><b>${s.wins ?? 0}</b>побед</div>
        <div><b>${s.round_wins ?? 0}</b>раундов закрыто</div><div><b>${s.kantrame ?? 0}</b>кантраме</div>
        <div><b>${s.points ?? 0}</b>очков всего</div><div><b>${s.best_game ?? '—'}</b>лучшая партия</div>
      </div>
      <div id="chartsBox" class="charts"></div>
      <div id="competeBox" class="compete"></div>
      <div id="collectBox" class="collect"></div>
      <div class="row wrap" style="margin:.2rem 0 1rem"><button id="btnYear">Итоги ${new Date().getFullYear()} года</button></div>
      <h3>Личные встречи</h3><div id="h2hList" class="h2h"><p class="small muted">Загрузка…</p></div>
      <h3 style="margin-top:1rem">История партий</h3><div id="historyList" class="history"><p class="small muted">Загрузка…</p></div>
      <h3 style="margin-top:1rem">Достижения ${got}/${p.achievements.length}</h3>
      <p class="small muted">★ — достижения на витрине рядом с вашим именем (до трёх). Если не выбрать, показываются самые редкие.</p>${ach}
      <div class="row" style="margin-top:1rem;justify-content:flex-end"><button data-act="close">Закрыть</button></div>`);
    $('btnYear').onclick = () => modals.year(new Date().getFullYear());
    renderCompete();
    renderCollect();
    api('/api/charts').then(r => r.ok && renderCharts($('chartsBox'), r.charts));
    api('/api/h2h').then(r => {
      const list = (r.opponents || []).slice(0, 10);
      $('h2hList').innerHTML = list.length ? list.map(o => `<div class="h2h-row"><span class="grow">${esc(o.login)}</span><b class="score">${o.wins} : ${o.losses}</b><span class="small muted">${o.games} ${plural(o.games, 'партия', 'партии', 'партий')}</span></div>`).join('')
        : '<p class="small muted">Сыграйте с живыми соперниками — здесь появится счёт против каждого.</p>';
    });
    api('/api/history').then(r => {
      const list = (r.games || []).slice(0, 12);
      $('historyList').innerHTML = list.length ? list.map(g => `<div class="h-row ${g.won ? 'won' : ''}"><span class="when small muted">${new Date(g.finished_at).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })}</span>
        <span class="grow"><b>${esc(g.room)}</b><span class="small muted"> · ${g.players.map(x => esc(x.name)).join(', ')}</span></span>
        <b class="score">${g.won ? 'победа' : g.total}</b>${g.replay_id ? `<button data-replay="${g.replay_id}" class="ghost">Смотреть</button>` : ''}</div>`).join('')
        : '<p class="small muted">Пока нет законченных партий.</p>';
      $('historyList').querySelectorAll('[data-replay]').forEach(b => { b.onclick = () => modals.replay(Number(b.dataset.replay)); });
    });
    $('subtitleSel').onchange = async e => { await saveSettings({ subtitle: e.target.value }); modals.profile(); };
    $('wreathSel').onchange = async e => { await saveSettings({ wreath: e.target.value }); modals.profile(); };
    const bd = () => { const d = $('bdDay').value, m = $('bdMonth').value; if ((d && m) || (!d && !m)) saveSettings({ birthday: d && m ? `${m}-${d}` : '' }); };
    $('bdDay').onchange = bd; $('bdMonth').onchange = bd;
    $('modalBody').querySelectorAll('[data-ava]').forEach(b => {
      const av = (p.avatars || []).find(a => a.id === b.dataset.ava);
      if (av && !av.unlocked) { b.onclick = e => showUnlock({ ...av, name: av.name || 'Аватарка' }, e.currentTarget); return; }
      b.onclick = async () => {
        const r = await api('/api/avatar', { id: b.dataset.ava });
        if (!r.ok) return toast(r.error);
        modals.profile();
      };
    });
    $('avaFile').onchange = async e => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const r = await api('/api/avatar/photo', { data: await squarePhoto(file) });
        if (!r.ok) return toast(r.error);
        modals.profile();
      } catch { toast('Не удалось прочитать картинку'); }
    };
    $('modalBody').querySelectorAll('[data-pick]').forEach(b => {
      b.onclick = async () => {
        const id = b.dataset.pick;
        let next = showcase.includes(id) ? showcase.filter(x => x !== id) : [...showcase, id];
        if (next.length > 3) return toast('На витрине помещается три достижения: сначала уберите одно');
        await saveSettings({ showcase: next });
        modals.profile();
      };
    });
  },

  /** Профиль другого игрока: карточка, звание, статистика, живые медали, талисманы, счёт против вас. */
  async player(login) {
    const r = await api('/api/player/' + encodeURIComponent(login));
    if (!r.ok) return toast(r.error || 'Профиль не открылся');
    const p = r.player, s = p.stats, f = p.flair;
    const AN = { fox: 'Лиса', bear: 'Медведь', cat: 'Кот', owl: 'Сова', panda: 'Панда', hedgehog: 'Ёж', puma: 'Пума', klaus: 'Клаус', snake: 'Змей', roach: 'Таракан' };
    const rate = s.games ? Math.round((100 * s.wins) / s.games) : 0;
    const hours = Math.round(s.play_seconds / 3600);
    openModal(`${playerCardHtml(p.login, f)}
      ${f?.level ? `<div class="level level-open" role="button" data-rank="${f.level}" data-xp="${f.xp}" data-games="${f.games ?? ''}" title="Путь званий">
        ${rankSrc(f.level) ? `<img class="level-img" src="${rankSrc(f.level)}" alt="">` : ''}<div class="grow"><b>Уровень ${f.level}</b> · ${esc(f.title)} <span class="open-path">Путь званий ›</span>
        <div class="small muted">${p.elo ? `Эло ${p.elo.elo} · лига «${esc(p.elo.league.name)}» · ` : ''}достижений: ${p.achievements}</div></div></div>` : ''}
      ${p.vs && p.vs.games ? `<div class="vs-line">Ваш счёт против ${esc(p.login)}: <b>${p.vs.wins} : ${p.vs.losses}</b> <span class="small muted">за ${p.vs.games} ${plural(p.vs.games, 'партию', 'партии', 'партий')}</span></div>` : ''}
      <div class="stats">
        <div><b>${s.games}</b>партий</div><div><b>${s.wins}</b>побед (${rate} %)</div>
        <div><b>${s.round_wins}</b>раундов закрыто</div><div><b>${s.kantrame}</b>кантраме</div>
        <div><b>${s.points.toLocaleString('ru')}</b>очков всего</div><div><b>${s.best_round || '—'}</b>лучший раунд</div>
        <div><b>${s.best_streak || 0}</b>побед подряд</div><div><b>${s.bridge_takes}</b>взято с моста</div>
        <div><b>${s.swaps}</b>джокеров отобрано</div><div><b>${hours}</b>${plural(hours, 'час', 'часа', 'часов')} за столом</div>
      </div>
      ${p.medals.length ? `<h3>Живые медали</h3><div class="medals">${p.medals.map(m => `<div class="medal ${MEDAL_CLASS[m.place]}">${medalIcon(m.id, m.place)} <b>${esc(m.name)}</b> <span class="small muted">${m.value} ${esc(m.unit)}</span></div>`).join('')}</div>` : ''}
      ${p.pets.length ? `<h3>Талисманы</h3><div class="mascots">${p.pets.map(x => `<span class="pet-pick${f?.mascot?.id === x.id ? ' on' : ''}" data-pet="${x.id}" data-pet-level="${x.level}" role="button">${petHtml(x, 'm')}<span>${AN[x.id]} · ${x.level}</span></span>`).join('')}</div>` : ''}
      ${s.games >= 10 ? `<div class="challenge row"><span class="grow"><b>Тень ${esc(p.login)}</b><br><span class="small muted">Бот, который играет в манере ${esc(p.login)} — по статистике партий. Дуэль до 500.</span></span><button id="shadowPlay">Сыграть</button></div>` : ''}
      ${p.login !== app.profile?.user.login ? `<details class="gift-box"><summary>🎁 Подарить фишки</summary>
        <div class="row wrap"><select id="giftChips">${[10, 50, 100, 200, 500].map(n => `<option>${n}</option>`).join('')}</select>
        <input id="giftText" maxlength="140" placeholder="Пожелание (необязательно)" class="grow"><button id="giftSend" class="primary">Подарить</button></div>
        <p class="small muted">Только друзьям; у вас ${app.profile?.chips ?? '?'} фишек, в сутки — до 1000.</p></details>` : ''}
      <p class="small muted">Играет с ${new Date(p.since).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })}.</p>
      <div class="row" style="justify-content:flex-end"><button data-act="close">Закрыть</button></div>`, {}, 'player');
    if ($('shadowPlay')) $('shadowPlay').onclick = async () => { const x = await emit('playShadow', { login: p.login }); if (!x.ok) return toast(x.error); closeModal(); };
    if ($('giftSend')) $('giftSend').onclick = async () => {
      const g = await api('/api/gift', { to: p.login, chips: Number($('giftChips').value), text: $('giftText').value });
      if (!g.ok) return toast(g.error);
      if (app.profile) app.profile.chips = g.chips;
      toast(`Подарок отправлен! У вас осталось ${g.chips} фишек`);
      closeModal();
    };
  },

  /** Семейное древо: кто кого пригласил. Корни — те, кого никто не звал. */
  async tree() {
    const r = await api('/api/tree');
    if (!r.ok) return toast(r.error);
    const kids = new Map();
    for (const u of r.tree) kids.set(u.parent ?? 0, [...(kids.get(u.parent ?? 0) || []), u]);
    const ids = new Set(r.tree.map(u => u.id));
    // Если пригласивший удалён — считаем корнем.
    for (const u of r.tree) if (u.parent && !ids.has(u.parent)) kids.set(0, [...(kids.get(0) || []), u]);
    const branch = (pid, depth) => (kids.get(pid) || []).map(u => `<li>${playerHtml(u.login, u.flair, 's')}
      ${(kids.get(u.id) || []).length ? `<span class="small muted"> · пригласил(а): ${(kids.get(u.id) || []).length}</span><ul>${branch(u.id, depth + 1)}</ul>` : ''}</li>`).join('');
    const me = r.tree.find(u => u.login === app.profile?.user.login);
    const inviter = me?.parent ? r.tree.find(u => u.id === me.parent)?.login : '';
    openModal(`<h2>Семейное древо</h2>
      <p class="small muted">Кто кого привёл в «Тысячу Благого». Новички, пришедшие по вашей ссылке на стол, попадают к вам сами.</p>
      <ul class="tree">${branch(0, 0)}</ul>
      <label class="row small" style="margin-top:1rem;gap:.5rem">Меня пригласил(а)
        <input id="inviterIn" list="treeLogins" value="${esc(inviter || '')}" placeholder="логин" maxlength="20"><datalist id="treeLogins">${r.tree.filter(u => u.login !== app.profile?.user.login).map(u => `<option value="${esc(u.login)}">`).join('')}</datalist>
        <button id="inviterSave" class="ghost">Сохранить</button></label>
      <div class="row" style="margin-top:1rem;justify-content:flex-end"><button data-act="close">Закрыть</button></div>`, {}, 'tree');
    $('inviterSave').onclick = async () => {
      const x = await api('/api/inviter', { login: $('inviterIn').value.trim() });
      if (!x.ok) return toast(x.error);
      modals.tree();
    };
  },

  /** Учебник: урок за уроком, вопрос с вариантами; правильный ответ открывает следующий. */
  tutorial(i = Number(localStorage.getItem('tutorial') || 0)) {
    i = Math.min(i, LESSONS.length - 1);
    const L = LESSONS[i];
    const done = Number(localStorage.getItem('tutorial') || 0);
    openModal(`<h2>Учебник · урок ${i + 1} из ${LESSONS.length}</h2>
      <div class="tut-steps">${LESSONS.map((_, k) => `<button class="tut-dot${k === i ? ' cur' : ''}${k < done ? ' done' : ''}" data-tut="${k}" ${k > done ? 'disabled' : ''}>${k + 1}</button>`).join('')}</div>
      <h3>${esc(L.title)}</h3><p>${esc(L.text)}</p>
      ${L.cards ? '<div class="tut-cards" id="tutCards"></div>' : ''}
      <p><b>${esc(L.q)}</b></p>
      <div class="stack tut-options">${L.options.map((o, k) => `<button class="ghost" data-ans="${k}">${esc(o)}</button>`).join('')}</div>
      <div class="row" style="margin-top:1rem;justify-content:flex-end"><button data-act="close">Закрыть</button></div>`, {}, 'tutorial');
    if (L.cards) for (const card of L.cards) $('tutCards').appendChild(cardEl(card));
    $('modalBody').querySelectorAll('[data-tut]').forEach(b => { b.onclick = () => modals.tutorial(Number(b.dataset.tut)); });
    $('modalBody').querySelectorAll('[data-ans]').forEach(b => {
      b.onclick = async () => {
        if (Number(b.dataset.ans) !== L.answer) { b.classList.add('wrong'); return toast('Не совсем — перечитайте урок и попробуйте ещё'); }
        b.classList.add('right');
        if (i + 1 > done) localStorage.setItem('tutorial', String(i + 1));
        if (i + 1 < LESSONS.length) return setTimeout(() => modals.tutorial(i + 1), 450);
        const r = await api('/api/tutorial', {});
        toast(r.ok && r.reward ? `Учебник пройден! +${r.reward} фишек` : 'Учебник пройден!');
        closeModal();
      };
    });
  },

  /** Музей рекордов всех времён. */
  async museum() {
    const r = await api('/api/museum');
    if (!r.ok) return toast(r.error);
    const P = ['🥇', '🥈', '🥉'];
    openModal(`<h2>🏛 Музей рекордов</h2><p class="small muted">Лучшие достижения за всё время игры — не переходят, как живые медали, а остаются в истории.</p>
      <div class="noms">${r.museum.map(h => `<div class="nom"><b>${esc(h.name)}</b><span class="small muted">${esc(h.unit)}</span>
        ${h.top.length ? h.top.map((x, i) => `<div class="museum-row">${P[i]} ${esc(x.login)} <b>${x.v}</b>${x.at ? `<span class="small muted"> · ${new Date(x.at).toLocaleDateString('ru-RU')}</span>` : ''}</div>`).join('') : '<div class="small muted">пусто — станьте первым</div>'}</div>`).join('')}</div>
      <div class="row" style="margin-top:1rem;justify-content:flex-end"><button data-act="close">Закрыть</button></div>`, {}, 'museum');
  },

  /** Путь званий: все 30 уровней с нашивками, отсылками и опытом; текущий подсвечен. */
  rankPath(level, xp, games) {
    // Темп: сколько опыта в среднем даёт партия именно этому игроку (с достижениями и календарём).
    // Пока партий мало, темп неустойчив — берём средний (≈ 35) и смешиваем с личным.
    const own = xp && games ? xp / games : 35;
    const w = Math.min(1, (games || 0) / 30);
    const XP_GAME = Math.max(20, Math.round(own * w + 35 * (1 - w)));
    const left = need => Math.max(1, Math.ceil((need - (xp || 0)) / XP_GAME));
    const items = TITLES.map((t, i) => {
      const L = i + 1, need = xpFor(L), next = L < MAX_LEVEL ? xpFor(L + 1) : null;
      const state = L < level ? 'done' : L === level ? 'cur' : 'todo';
      const src = rankSrc(L);
      const pic = src ? `<img src="${src}" alt="">` : `<span class="rp-num">${L}</span>`;
      const bar = state === 'cur' && next && xp !== null
        ? `<div class="xpbar"><span style="width:${Math.min(100, Math.round((100 * (xp - need)) / (next - need)))}%"></span></div>
           <small>опыт ${xp} из ${next} — до следующего звания ещё ≈ ${left(next)} ${plural(left(next), 'партия', 'партии', 'партий')}</small>` : '';
      return `<li class="rp rp-${state}"${state === 'cur' ? ' id="rpCur"' : ''}><span class="rp-pic">${pic}</span>
        <div class="grow"><b><span class="rp-l">${L}</span> ${esc(t)}</b>${state === 'cur' ? ' <em class="rp-here">вы здесь</em>' : ''}
        <small class="muted">${esc(REFS[i] || '')}</small>
        <small class="muted">${L === 1 ? 'с первой партии' : state === 'todo' && xp !== null
          ? `с ${need.toLocaleString('ru')} опыта · ещё ≈ ${left(need)} ${plural(left(need), 'партия', 'партии', 'партий')}`
          : `с ${need.toLocaleString('ru')} опыта${state === 'done' ? ' · пройдено ✓' : ''}`}</small>${bar}</div></li>`;
    }).join('');
    openModal(`<h2>Путь званий</h2>
      <p class="small muted">Опыт: партия +20, победа +30, закрытый раунд +5, кантраме +25, награды календаря; достижения +5…40 по редкости, но в сумме не больше половины опыта за партии. Всего 30 званий — от «Зелёного сукна» до «Легенды Тысячи».
      ${xp !== null ? `<br>Оценка партий — по ${games ? 'вашему темпу' : 'среднему темпу'}: ≈ ${XP_GAME} опыта за партию. Чем выше звание, тем дольше путь.` : ''}</p>
      <ol class="rank-path">${items}</ol>
      <div class="row" style="margin-top:1rem;justify-content:flex-end"><button data-act="close">Закрыть</button></div>`, {}, 'ranks');
    $('rpCur')?.scrollIntoView({ block: 'center' });
  },

  petLevels(m) {
    const AN = { fox: 'Лиса', bear: 'Медведь', cat: 'Кот', owl: 'Сова', panda: 'Панда', hedgehog: 'Ёж', puma: 'Пума', klaus: 'Клаус', snake: 'Змей', roach: 'Таракан' };
    const cells = Array.from({ length: MS.MAX_LEVEL }, (_, i) => {
      const L = i + 1;
      const st = MS.stageOf(L), tier = MS.tierOf(L);
      const pet = { id: m.id, level: L, stage: st.id, stageName: MS.levelName(L), tier: tier.id, tierName: tier.name, stars: MS.starsOf(L) };
      const pts = MS.pointsFor(L);
      return `<div class="pet-cell${L === m.level ? ' cur' : ''}">${petHtml(pet, 'l', L > m.level)}
        <span><b>${L}</b> · ${esc(MS.levelName(L))}<br>${L === 1 ? 'с начала' : `${pts} оч. ≈ ${Math.max(1, Math.round(pts / 23))} п.`}</span></div>`;
    }).join('');
    openModal(`<h2>${AN[m.id]}: все уровни</h2>
      <p class="small muted">Очки талисмана: партия +10, победа +10, закрытый раунд +2. Каждый следующий уровень требует в 1,2 раза больше, чем предыдущий.
      У каждого уровня своё название и облик, оправа меняется каждые 5 уровней (бронза, серебро, золото, изумруд, рубин, на 30-м бриллиант), звёзды — на каждом уровне.</p>
      <div class="pet-grid">${cells}</div>
      <div class="row" style="margin-top:1.4rem;justify-content:flex-end"><button data-act="close">Закрыть</button></div>`, {}, 'pets');
  },

  async puzzle() {
    const r = await api('/api/puzzle');
    const p = r.puzzle;
    if (!p) return toast('Задачи на сегодня нет');
    const cardsHtml = (cards, cls = '') => `<div class="pz-cards ${cls}">${cards.map(c => `<span data-card="${c.id}"></span>`).join('')}</div>`;
    const a = p.answered;
    openModal(`<h2>Задача дня</h2>
      <p>${p.opened ? 'Вы открыты.' : 'Вы ещё не открылись.'} Карта взята, выкладывать больше нечего. <b>Какую карту сбросить?</b></p>
      <div class="pz-info small muted">Счёт: вы ${p.scores[0]}, соперник ${p.scores[1]} · у соперника ${p.opponentCards} карт · в колоде ${p.deck}${p.bridgeTop ? ' · верх моста:' : ''}</div>
      ${p.bridgeTop ? cardsHtml([p.bridgeTop], 'one') : ''}
      ${p.melds.length ? `<h3>На столе</h3><div class="pz-melds">${p.melds.filter(m => !m.closed).map(m => `<div><small class="muted">${m.owner}</small>${cardsHtml(m.cards, 'meld')}</div>`).join('')}</div>` : ''}
      <h3>Ваша рука</h3>${cardsHtml(p.hand, 'hand')}
      <div id="pzResult" class="pz-result">${a ? (a.correct ? `<b class="ok">Верно!</b> Лучший сброс найден.` : `<b class="bad">Не лучший ход.</b> Ваш выбор — ${a.place}-й по оценке.`) + ' Подсвечен лучший сброс.' : 'Нажмите на карту, которую сбросили бы.'}</div>
      <div class="row" style="margin-top:1rem;justify-content:space-between"><span class="small muted">Решено задач: ${p.solved} · серия: ${p.streak}</span><button data-act="close">Закрыть</button></div>`, {}, 'puzzle');
    const all = [...(p.bridgeTop ? [p.bridgeTop] : []), ...p.melds.flatMap(m => m.cards), ...p.hand];
    $('modalBody').querySelectorAll('[data-card]').forEach(slot => {
      const c = all.find(x => x.id === slot.dataset.card);
      slot.replaceWith(cardEl(c));
    });
    const mark = (best, mine) => $('modalBody').querySelectorAll('.pz-cards.hand .card').forEach(el => {
      el.classList.toggle('best', best.includes(el.dataset.id));
      el.classList.toggle('picked', el.dataset.id === mine);
    });
    if (a) mark(a.best, a.answer);
    else $('modalBody').querySelectorAll('.pz-cards.hand .card').forEach(el => {
      el.classList.add('pickable');
      el.onclick = async () => {
        const res = await api('/api/puzzle', { card: el.dataset.id });
        if (!res.ok) return toast(res.error);
        const x = res.puzzle;
        mark(x.answered.best, x.answered.answer);
        $('pzResult').innerHTML = x.answered.correct ? '<b class="ok">Верно!</b> Это лучший сброс по оценке Гроссмейстера.' : `<b class="bad">Не лучший ход.</b> Ваш выбор — ${x.answered.place}-й по оценке. Лучший подсвечен.`;
        $('modalBody').querySelectorAll('.pz-cards.hand .card').forEach(e => { e.onclick = null; e.classList.remove('pickable'); });
        play(x.answered.correct ? 'win' : 'error');
        if (x.answered.correct) celebrate(1);
        for (const u of x.unlocked || []) notice(`<b>Достижение получено:</b> ${esc(u.name)}`);
        loadPuzzleInfo();
      };
    });
  },

  async replay(id) {
    const r = await api('/api/replay/' + id);
    if (!r.ok) return toast(r.error);
    openModal('<div id="rpHost"></div>', {}, 'replay');
    $('modal').querySelector('.panel').classList.add('wide');
    const stop = mountReplay($('rpHost'), r.replay);
    const close = $('modal').querySelector('[data-act="close"]');
    close.onclick = () => { stop(); closeModal(); };
  },

  async year(y) {
    const s = await api('/api/year/' + y);
    if (!s.ok) return toast(s.error);
    const M = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
    const max = Math.max(1, ...s.months);
    const text = `Мой ${y} в «Тысяче Благого»: ${s.games} партий, ${s.wins} побед, лучший раунд ${s.bestRound}.`;
    openModal(`<div class="year-card">
      <div class="year-top"><span class="small">Итоги года</span><b>${y}</b></div>
      ${s.games ? `<div class="year-grid">
        <div><b>${s.games}</b>партий</div><div><b>${s.wins}</b>побед</div><div><b>${s.rounds}</b>раундов</div>
        <div><b>${s.points}</b>очков</div><div><b>${s.bestRound}</b>лучший раунд</div><div><b>${s.kantrame}</b>кантраме</div>
      </div>
      <div class="year-months">${s.months.map((n, i) => `<span title="${M[i]}: ${n}"><i style="height:${Math.round((100 * n) / max)}%"></i><small>${M[i][0].toUpperCase()}</small></span>`).join('')}</div>
      <ul class="year-facts">
        ${s.bestGame ? `<li>Лучшая партия — <b>${s.bestGame.total}</b> очков («${esc(s.bestGame.room)}»)</li>` : ''}
        ${s.favorite ? `<li>Чаще всего играли с <b>${esc(s.favorite.login)}</b>: ${s.favorite.games} ${plural(s.favorite.games, 'партия', 'партии', 'партий')}</li>` : ''}
        ${s.busiestMonth != null ? `<li>Самый жаркий месяц — <b>${M[s.busiestMonth]}</b></li>` : ''}
        ${s.chaos ? `<li>Партий в «Хаосе»: <b>${s.chaos}</b></li>` : ''}${s.fast ? `<li>Быстрых партий до 500: <b>${s.fast}</b></li>` : ''}
      </ul>` : '<p>В этом году партий пока не было. Самое время сесть за стол!</p>'}
    </div>
    <div class="row wrap" style="margin-top:1rem;justify-content:flex-end">
      ${s.games ? `<a class="button" target="_blank" rel="noopener" href="https://t.me/share/url?url=${encodeURIComponent(location.origin)}&text=${encodeURIComponent(text)}">Поделиться в Telegram</a>` : ''}
      <button data-act="close">Закрыть</button></div>`, {}, 'year');
  },

  async friends() {
    const r = await emit('friends');
    if (!r.ok) return toast(r.error);
    app.friends = r;
    const h = await api('/api/h2h');
    app.h2h = new Map((h.opponents || []).map(o => [o.id, o]));
    renderFriends();
  },

  async leaders() {
    const r = await api('/api/leaderboard');
    const rows = (r.leaderboard || []).map((x, i) => `<tr><td>${i + 1}. ${playerHtml(x.login, x.flair, 's')}</td><td>${x.wins}</td><td>${x.games}</td><td>${x.round_wins}</td><td>${x.points}</td></tr>`).join('');
    const board = (r.medals || []).map(n => `<div class="nom"><b>${esc(n.name)}</b><span class="small muted">${esc(n.unit)}</span>
      ${n.holders.length ? n.holders.map(h => `<div class="medal ${MEDAL_CLASS[h.place]}">${medalIcon(n.id, h.place)} ${esc(h.login)} <span class="small muted">${h.value}</span></div>`).join('') : '<div class="small muted">свободно</div>'}</div>`).join('');
    const c = await api('/api/compete');
    const lg = id => `<span class="league l-${id}">${esc((c.leagues || []).find(l => l.id === id)?.name || '')}</span>`;
    const MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
    const season = c.season ? `${MONTHS[Number(c.season.season.slice(5)) - 1]} ${c.season.season.slice(0, 4)}` : '';
    openModal(`<h2>Рейтинг</h2>
      <div class="rank-cols">
        <section><h3>Лиги · Эло</h3>${(c.eloTop || []).length ? `<ol class="rank-list">${c.eloTop.map(r => `<li><span class="grow">${esc(r.login)}</span>${lg(r.league.id)}<b>${r.elo}</b></li>`).join('')}</ol>` : '<p class="small muted">Рейтинг появится после первых партий.</p>'}</section>
        <section><h3>Сезон: ${season}</h3>${(c.seasonTop || []).length ? `<ol class="rank-list">${c.seasonTop.map(r => `<li><span class="grow">${esc(r.login)}</span><b>${r.points}</b><span class="small muted">${r.games} п.</span></li>`).join('')}</ol>` : '<p class="small muted">В этом месяце ещё никто не играл.</p>'}
          <p class="small muted">Победа — 3 очка, партия — 1, кантраме — +1. Победитель месяца — «Чемпион сезона».</p></section>
        <section><h3>Клубы</h3>${(c.clubTop || []).length ? `<ol class="rank-list">${c.clubTop.map(r => `<li><span class="grow">${esc(r.name)}</span><b>${r.points}</b><span class="small muted">${r.members} чел.</span></li>`).join('')}</ol>` : '<p class="small muted">Клубов пока нет: создайте свой в профиле.</p>'}</section>
      </div>
      <div class="row" style="margin:.6rem 0"><button id="openMuseum" class="ghost">🏛 Музей рекордов всех времён</button></div>
      <h3>Живые медали</h3><p class="small muted">Медаль принадлежит тому, кто держит рекорд сейчас. Побьёте рекорд, и она перейдёт к вам.</p>
      <div class="noms">${board}</div>
      <h3>Таблица</h3><table class="grid"><tr><th>Игрок</th><th>Победы</th><th>Партии</th><th>Раунды</th><th>Очки</th></tr>${rows || '<tr><td colspan="5">Пока никого</td></tr>'}</table>
      <div class="row" style="margin-top:1rem;justify-content:flex-end"><button data-act="close">Закрыть</button></div>`);
    $('openMuseum').onclick = () => modals.museum();
  },

  settings() {
    const p = app.profile;
    const sample = [{ id: 'a', suit: 'S', rank: 1 }, { id: 'b', suit: 'H', rank: 13 }, { id: 'c', suit: 'D', rank: 12 }, { id: 'd', suit: 'C', rank: 11 }, { id: 'e', joker: true, color: 'red' }];
    openModal(`<h2>Оформление</h2>
      <div id="unlockHint" class="unlock-hint hidden" role="status"></div>
      ${app.room?.style && app.room.hostId !== app.room.me ? `<label class="row own-style"><input type="checkbox" id="ownStyle" ${p.settings.ownStyle ? 'checked' : ''}>
        За чужим столом — моё оформление <span class="small muted">(иначе — как у хозяина стола, ${esc(app.room.hostName || '')})</span></label>` : ''}
      <h3>Колода</h3><div id="deckList" class="stack"></div>
      <h3 style="margin-top:1rem">Стол</h3><div id="tableList" class="gallery tables"></div>
      <h3 style="margin-top:1rem">Рубашка</h3><div id="backList" class="gallery"></div>
      <h3 style="margin-top:1rem">Звук</h3>
      <div class="row wrap"><label class="row"><input type="checkbox" id="soundToggle" ${p.settings.sound ? 'checked' : ''}> Включён</label>
        <select id="soundPack" aria-label="Набор звуков">${SOUND_PACKS.map(x => `<option value="${x.id}" ${x.id === p.settings.soundPack ? 'selected' : ''}>${x.name}</option>`).join('')}</select>
        <button id="soundTry" class="ghost">Послушать</button></div>
      <h3 style="margin-top:1rem">Анимация побед</h3>
      <div id="fxList" class="row wrap"></div>
      <h3 style="margin-top:1rem">Удобство</h3>
      <label class="row"><input type="checkbox" id="notifyTg" ${p.settings.notifyTg !== false ? 'checked' : ''} ${p.user.telegram ? '' : 'disabled'}> Уведомления в Telegram: «ваш ход», «зовут за стол», «партия отложена»${p.user.telegram ? '' : ' <span class="small muted">(откройте игру из Telegram один раз, чтобы привязать)</span>'}</label>
      <label class="row"><input type="checkbox" id="coach" ${p.settings.coach !== false ? 'checked' : ''}> Тренер: после раунда показывать сбросы, которые можно было сыграть лучше</label>
      <label class="row"><input type="checkbox" id="bigMode" ${p.settings.bigMode ? 'checked' : ''}> Крупный режим — большие карты, кнопки и текст</label>
      <label class="row"><input type="checkbox" id="gestures" ${p.settings.gestures !== false ? 'checked' : ''}> Жесты: смахнуть карту вверх — в мост, двойной тап — в комбинацию</label>
      <label class="row">Атмосфера за столом
        <select id="ambience">${[['auto', 'По сезону (зимой снег)'], ['none', 'Без эффектов'], ['snow', 'Снег'], ['rain', 'Дождь за окном'], ['fire', 'Отблески камина']].map(([v, t]) => `<option value="${v}" ${(p.settings.ambience || 'auto') === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <div class="row" style="margin-top:1rem;justify-content:flex-end"><button data-act="close">Готово</button></div>`);
    const deckList = $('deckList');
    for (const d of p.decks) {
      const b = document.createElement('button');
      b.className = 'row' + (d.id === p.settings.deck ? ' primary' : '');
      const prev = document.createElement('span');
      prev.className = 'deck-preview';
      sample.forEach(c => prev.appendChild(cardEl(c, { deckId: d.id })));
      const name = document.createElement('span');
      name.className = 'grow';
      name.textContent = d.name;
      b.append(name, prev);
      b.title = d.attribution || '';
      // Сезонная колода: вне сезона видна, но закрыта.
      const MN = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
      const off = Array.isArray(d.season) && !d.season.includes(new Date().getMonth() + 1);
      if (d.season) name.textContent += ` · сезонная (${d.season.map(m => MN[m - 1]).join(', ')})`;
      if (off) b.classList.add('locked');
      b.onclick = async () => { if (off) return toast('Эта колода откроется в свой сезон'); await saveSettings({ deck: d.id }); modals.settings(); };
      deckList.appendChild(b);
    }
    const tableList = $('tableList');
    for (const t of p.tables || []) {
      const item = document.createElement('button');
      item.className = 'item' + (t.id === p.settings.table ? ' active' : '') + (t.unlocked ? '' : ' locked');
      const thumb = document.createElement('span');
      thumb.className = 'table-thumb';
      thumb.style.backgroundImage = `url("/tables/${t.file}")`;
      const cap = document.createElement('span');
      const ach = p.achievements.find(a => a.id === t.achievement);
      cap.innerHTML = t.unlocked ? esc(t.name) : `${LOCK}${esc(t.name)}`;
      item.title = t.unlocked ? '' : `Как открыть: ${ach?.name ? `достижение «${ach.name}»` : ''}`;
      item.append(thumb, cap);
      item.onclick = t.unlocked ? async () => { await saveSettings({ table: t.id }); modals.settings(); } : e => showUnlock(t, e.currentTarget);
      tableList.appendChild(item);
    }
    const backList = $('backList');
    for (const bk of p.backs) {
      const item = document.createElement('button');
      item.className = 'item' + (bk.id === p.settings.back ? ' active' : '') + (bk.unlocked ? '' : ' locked');
      item.appendChild(backEl(bk.id));
      const cap = document.createElement('span');
      cap.innerHTML = bk.unlocked ? esc(bk.name) : `${LOCK}${esc(bk.name)}`;
      if (!bk.unlocked) item.title = 'Нажмите, чтобы узнать, как открыть';
      item.appendChild(cap);
      item.onclick = bk.unlocked ? async () => { await saveSettings({ back: bk.id }); modals.settings(); } : e => showUnlock(bk, e.currentTarget);
      backList.appendChild(item);
    }
    $('soundToggle').onchange = e => saveSettings({ sound: e.target.checked });
    $('bigMode').onchange = e => saveSettings({ bigMode: e.target.checked });
    $('coach').onchange = e => saveSettings({ coach: e.target.checked });
    $('notifyTg').onchange = e => saveSettings({ notifyTg: e.target.checked });
    $('gestures').onchange = e => saveSettings({ gestures: e.target.checked });
    $('ambience').onchange = e => saveSettings({ ambience: e.target.value });
    if ($('ownStyle')) $('ownStyle').onchange = async e => { await saveSettings({ ownStyle: e.target.checked }); applyRoomStyle(app.room); if (app.room?.game) table.update(app.room); };
    $('soundPack').onchange = e => saveSettings({ soundPack: e.target.value }).then(() => play('win'));
    $('soundTry').onclick = () => play('win');
    const fx = $('fxList');
    for (const e of EFFECTS) {
      const a = e.achievement ? p.achievements.find(x => x.id === e.achievement) : null;
      const open = !a || a.unlocked;
      const b = document.createElement('button');
      b.className = (p.settings.effect || 'confetti') === e.id ? 'primary' : open ? '' : 'locked-btn';
      b.innerHTML = open ? esc(e.name) : `${LOCK}${esc(e.name)}`;
      b.title = open ? 'Нажмите, чтобы выбрать и посмотреть' : `Откроется за достижение «${a.name}»: ${a.desc}`;
      b.onclick = async () => {
        if (!open) return toast(b.title);
        await saveSettings({ effect: e.id });
        celebrate(2, e.id);
        modals.settings();
      };
      fx.appendChild(b);
    }
  },

  scores() { openModal(table.scoresHtml() + '<div class="row" style="margin-top:1rem;justify-content:flex-end"><button data-act="close">Закрыть</button></div>'); },
};
document.querySelectorAll('[data-open]').forEach(b => { b.onclick = () => modals[b.dataset.open](); });
$('btnSound').onclick = () => saveSettings({ sound: !soundOn() });

// ---------- вход ----------
let authMode = 'login';
document.querySelectorAll('.tab').forEach(t => {
  t.onclick = () => {
    authMode = t.dataset.tab;
    document.querySelectorAll('.tab').forEach(x => x.classList.toggle('active', x === t));
    $('authSubmit').textContent = authMode === 'login' ? 'Войти' : 'Зарегистрироваться';
    $('authForm').password.autocomplete = authMode === 'login' ? 'current-password' : 'new-password';
  };
});
$('authForm').onsubmit = async e => {
  e.preventDefault();
  const f = e.target;
  const ref = new URLSearchParams(location.search).get('ref') || undefined;
  const r = await api(authMode === 'login' ? '/api/login' : '/api/register', { login: f.login.value, password: f.password.value, initData: tg?.initData, ref });
  if (!r.ok) return toast(r.error);
  if (r.token) app.token = r.token;
  setProfile(r);
  connect();
};
// «Забыли пароль?» — код приходит от бота в Telegram, привязанный к аккаунту.
const showReset = on => {
  $('resetForm').classList.toggle('hidden', !on);
  $('authForm').classList.toggle('hidden', on);
  $('forgotRow').classList.toggle('hidden', on);
  document.querySelector('.tabs').classList.toggle('hidden', on);
  if (on) { $('resetForm').login.value = $('authForm').login.value; $('resetStep2').classList.add('hidden'); }
};
$('forgotLink').onclick = e => { e.preventDefault(); showReset(true); };
$('resetBack').onclick = e => { e.preventDefault(); showReset(false); };
$('resetSend').onclick = async () => {
  const f = $('resetForm');
  if (!f.login.value.trim()) return toast('Введите логин');
  $('resetSend').disabled = true;
  const r = await api('/api/reset/request', { login: f.login.value });
  $('resetSend').disabled = false;
  if (!r.ok) return toast(r.error);
  $('resetStep2').classList.remove('hidden');
  $('resetSend').textContent = 'Прислать код ещё раз';
  toast('Код отправлен в Telegram');
  f.code.focus();
};
$('resetForm').onsubmit = async e => {
  e.preventDefault();
  const f = e.target;
  const r = await api('/api/reset/confirm', { login: f.login.value, code: f.code.value, password: f.password.value });
  if (!r.ok) return toast(r.error);
  toast('Пароль изменён');
  setProfile(r);
  connect();
};
// Регистрация в один тап внутри Telegram.
$('tgCreateBtn').onclick = async () => {
  const r = await api('/api/telegram/register', { initData: tg?.initData, login: $('tgLogin').value });
  if (!r.ok) return toast(r.error);
  app.token = r.token;
  setProfile(r);
  connect();
};

$('btnLogout').onclick = async () => {
  if (tg && app.profile?.user.telegram && !(await ask('Выйти и отвязать Telegram от аккаунта? Автовход перестанет работать.', { ok: 'Выйти' }))) return;
  if (tg) await api('/api/telegram/unlink', {});
  await api('/api/logout', {});
  app.socket?.disconnect();
  location.reload();
};

// ---------- лобби ----------
const fmtDate = t => new Date(t).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

function renderMyGames() {
  const box = $('myGamesList');
  box.replaceChildren();
  $('myGamesPanel').classList.toggle('hidden', !app.myGames.length);
  for (const g of app.myGames) {
    const el = document.createElement('div');
    el.className = 'room';
    el.innerHTML = `<div class="info"><b></b><div class="players"></div></div>
      <span class="tag ${g.paused ? '' : 'playing'}">${g.paused ? 'отложена' : 'идёт без вас'}</span>`;
    el.querySelector('b').textContent = `${g.name} · раунд ${g.round}`;
    el.querySelector('.players').textContent = g.players.map(p => `${p.name} ${p.total}`).join(' · ') + ` — ${fmtDate(g.updated)}`;
    const go = document.createElement('button');
    go.className = 'primary';
    go.textContent = g.paused ? 'Продолжить' : 'Вернуться';
    go.onclick = () => emit('resumeGame', { roomId: g.id }).then(r => !r.ok && toast(r.error));
    el.appendChild(go);
    if (g.paused && g.manager) {
      const del = document.createElement('button');
      del.className = 'ghost danger';
      del.textContent = '✕';
      del.title = 'Удалить партию';
      del.onclick = async () => (await ask(`Удалить партию «${g.name}» навсегда?`, { ok: 'Удалить', danger: true })) &&
        emit('deleteGame', { roomId: g.id }).then(r => !r.ok && toast(r.error));
      el.appendChild(del);
    }
    box.appendChild(el);
  }
}

function renderLobby() {
  renderMyGames();
  const box = $('roomList');
  box.replaceChildren();
  const q = $('roomSearch').value.trim().toLowerCase();
  const free = $('roomFree').checked;
  const list = app.lobby.filter(r =>
    (!q || r.name.toLowerCase().includes(q) || r.players.some(p => p.toLowerCase().includes(q))) &&
    (!free || (r.status !== 'playing' && r.players.length < r.maxPlayers)));
  if (!app.lobby.length) box.innerHTML = '<div class="empty"><b>Свободных столов пока нет</b><p class="muted">Создайте стол и позовите родных через «Друзья» или ссылкой, а можно сразу сыграть с ботом.</p></div>';
  else if (!list.length) box.innerHTML = '<p class="muted">Ничего не найдено.</p>';
  for (const r of list) {
    const el = document.createElement('div');
    el.className = 'room';
    const status = { waiting: 'набор', playing: 'идёт игра', finished: 'окончена' }[r.status];
    el.innerHTML = `<div class="info"><b></b><div class="players"></div></div><span class="tag ${r.status}">${status}</span><span class="muted small">${r.players.length}/${r.maxPlayers}</span>`;
    el.querySelector('b').textContent = r.name;
    el.querySelector('.players').textContent = r.players.join(', ');
    if (r.target === 500 || r.chaos) el.querySelector('.info b').insertAdjacentHTML('afterend', `${r.target === 500 ? ' <span class="tag on">до 500</span>' : ''}${r.chaos ? ' <span class="tag chaos">хаос</span>' : ''}`);
    const b = document.createElement('button');
    if (r.status === 'playing') {
      b.textContent = r.watchers ? `Смотреть · ${r.watchers}` : 'Смотреть';
      b.className = 'ghost';
      b.onclick = () => watchRoom(r.id);
    } else {
      b.textContent = 'Сесть';
      b.disabled = r.players.length >= r.maxPlayers;
      b.onclick = () => joinRoom(r.id);
    }
    el.appendChild(b);
    box.appendChild(el);
  }
}
$('roomSearch').oninput = renderLobby;
$('roomFree').onchange = renderLobby;
$('btnPause').onclick = async () => (await ask('Отложить партию? Все вернутся в лобби, а продолжить можно будет из «Моих партий» с того же места.', { ok: 'Отложить' })) &&
  emit('pauseGame').then(r => !r.ok && toast(r.error));

// ---------- награда дня и рекорды дня ----------
/** Профиль: талисман, путешествие, альбом золотых карт. */
/** Ступени мастерства: бронза → серебро → золото → алмаз по каждому счётчику, с прогрессом до следующей. */
const MASTERY = [
  ['wins', 'Победы', [10, 50, 200, 1000]], ['round_wins', 'Закрытые раунды', [25, 150, 600, 2500]],
  ['kantrame', 'Кантраме', [1, 10, 50, 200]], ['bridge_takes', 'Взятия из моста', [20, 150, 600, 2000]],
  ['swaps', 'Отобранные джокеры', [5, 40, 150, 500]], ['games', 'Партии', [20, 100, 500, 2000]],
];
const TIER = [['bronze', 'бронза'], ['silver', 'серебро'], ['gold', 'золото'], ['diamond', 'алмаз']];
function masteryHtml(s = {}, f) {
  const rows = MASTERY.map(([k, name, th]) => {
    const v = Number(s[k]) || 0;
    const got = th.filter(t => v >= t).length;
    const next = th[got];
    const prev = got ? th[got - 1] : 0;
    const pct = next ? Math.round((100 * (v - prev)) / (next - prev)) : 100;
    return `<div class="mastery-row"><span class="m-name">${name}</span>
      <span class="m-tiers">${TIER.map(([id, t], i) => `<i class="m-tier t-${id}${i < got ? ' on' : ''}" title="${t}: ${th[i]}"></i>`).join('')}</span>
      <span class="m-bar"><span style="width:${pct}%"></span></span>
      <span class="small muted">${v}${next ? ` / ${next}` : ' — алмаз!'}</span></div>`;
  }).join('');
  const st = f?.streak ? `<p class="small">Серия дней игры: <b>${f.streak}</b> ${plural(f.streak, 'день', 'дня', 'дней')} подряд${f.frame ? ` — рамка «${{ bronze: 'бронза', silver: 'серебро', gold: 'золото' }[f.frame]}» на карточке` : ''}. Рамки: 7 дней — бронза, 30 — серебро, 100 — золото.</p>` : '';
  return `<h3>Ступени мастерства</h3>${st}<div class="mastery">${rows}</div>`;
}

/** Графики профиля: партии и победы по месяцам, очки последних партий. Простой SVG, без библиотек. */
function renderCharts(box, c) {
  if (!box || !c) return;
  const MONTHS = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
  const m = c.months.slice(-12);
  if (!m.length) { box.innerHTML = ''; return; }
  const W = 560, H = 150, pad = 22, bw = Math.min(34, (W - pad * 2) / m.length - 8);
  const max = Math.max(...m.map(x => x.games), 1);
  const bars = m.map((x, i) => {
    const xPos = pad + i * ((W - pad * 2) / m.length) + 4;
    const hg = (x.games / max) * (H - 40), hw = (x.wins / max) * (H - 40);
    const rate = Math.round((100 * x.wins) / x.games);
    return `<g><title>${MONTHS[Number(x.month.slice(5)) - 1]} ${x.month.slice(0, 4)}: ${x.games} партий, ${x.wins} побед (${rate} %)</title>
      <rect x="${xPos}" y="${H - 20 - hg}" width="${bw}" height="${hg}" rx="3" class="ch-games"/>
      <rect x="${xPos}" y="${H - 20 - hw}" width="${bw}" height="${hw}" rx="3" class="ch-wins"/>
      <text x="${xPos + bw / 2}" y="${H - 6}" class="ch-lbl">${MONTHS[Number(x.month.slice(5)) - 1]}</text>
      <text x="${xPos + bw / 2}" y="${H - 24 - hg}" class="ch-val">${rate}%</text></g>`;
  }).join('');
  const L = c.last, lmax = Math.max(...L.map(x => x.total), 1000), lmin = Math.min(...L.map(x => x.total), 0);
  const px = i => pad + (i * (W - pad * 2)) / Math.max(1, L.length - 1), py = v => 10 + ((lmax - v) / (lmax - lmin || 1)) * (H - 40);
  const line = L.map((x, i) => `${i ? 'L' : 'M'}${px(i).toFixed(1)} ${py(x.total).toFixed(1)}`).join(' ');
  const dots = L.map((x, i) => `<circle cx="${px(i).toFixed(1)}" cy="${py(x.total).toFixed(1)}" r="${x.won ? 4 : 2.5}" class="${x.won ? 'ch-win' : 'ch-dot'}"><title>${new Date(x.at).toLocaleDateString('ru-RU')}: ${x.total} очков${x.won ? ', победа' : ''}</title></circle>`).join('');
  box.innerHTML = `<h3>Статистика по месяцам</h3>
    <svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="Партии и победы по месяцам">${bars}</svg>
    <p class="small muted"><i class="lg lg-games"></i> партии · <i class="lg lg-wins"></i> победы · над столбцом — доля побед</p>
    ${L.length > 1 ? `<h3>Очки в последних ${L.length} партиях</h3>
    <svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="Очки в последних партиях">
      <line x1="${pad}" x2="${W - pad}" y1="${py(1000)}" y2="${py(1000)}" class="ch-goal"/><text x="${W - pad}" y="${py(1000) - 4}" class="ch-lbl" text-anchor="end">1000</text>
      <path d="${line}" class="ch-line"/>${dots}</svg>
    <p class="small muted">крупная точка — победа</p>` : ''}`;
}

async function renderCollect() {
  const box = $('collectBox');
  if (!box) return;
  const c = await api('/api/collect');
  if (!c.ok) return;
  const AN = { fox: 'Лиса', bear: 'Медведь', cat: 'Кот', owl: 'Сова', panda: 'Панда', hedgehog: 'Ёж', puma: 'Пума', klaus: 'Клаус', snake: 'Змей', roach: 'Таракан' };
  const m = c.mascot;
  const owned = Object.keys(c.album).length;
  const t = c.travel;
  box.innerHTML = `<h3>Талисман</h3>
    <p class="small muted">Выбирайте любого зверя в любой момент — растёт только тот, кто сейчас с вами за столом, так что все растут по очереди. Каждый, кто дорастёт до 30-го уровня, открывает свою рубашку.</p>
    <div class="mascots">${c.pets.list.map(x => {
      const canNew = !x.owned;
      return `<button class="ghost pet-pick${m?.id === x.id ? ' on' : ''}${x.owned || canNew ? '' : ' locked'}" data-mascot="${x.id}"
        title="${AN[x.id]}${x.owned ? ` · уровень ${x.level}` : canNew ? ' — взять с собой' : ' — пока закрыт'}">
        ${x.owned ? petHtml(x, 'm') : `<img src="/avatars/${x.id}.webp" alt="" ${petImgError(x.id)}>`}<span>${AN[x.id]}${x.owned ? ` · ${x.level}` : canNew ? ' · новый' : ' 🔒'}</span></button>`;
    }).join('')}</div>
    ${m ? `<div class="mascot-now">${petHtml(m, 'l')}<div class="grow"><b>${AN[m.id]} · уровень ${m.level} из ${MS.MAX_LEVEL}</b>
        <div class="small muted">${esc(m.stageName)} · оправа: ${esc(m.tierName)}</div>
        <div class="xpbar"><span style="width:${m.next ? Math.round((100 * (m.points - m.cur)) / (m.next - m.cur)) : 100}%"></span></div>
        <span class="small muted">${m.next ? `${m.points} из ${m.next} очков до ${m.level + 1}-го уровня (≈ ${Math.max(1, Math.ceil((m.next - m.points) / 23))} ${plural(Math.max(1, Math.ceil((m.next - m.points) / 23)), 'партия', 'партии', 'партий')})` : 'Высший уровень!'}</span></div>
        <button id="petLevels" class="ghost">Все уровни</button></div>`
      : '<p class="small muted">Выберите талисмана: он стоит рядом с вашим именем и растёт вместе с вами — 30 уровней.</p>'}
    <h3>Путешествие</h3>
    <ol class="route">${t.stops.map(s => `<li class="${s.done ? 'done' : ''}" ${s.done && (app.art?.postcards || []).includes(s.region === '*' ? 'world' : s.region) ? `data-postcard="${s.region === '*' ? 'world' : s.region}" title="Открытка: нажмите"` : ''}><i></i><span>${esc(s.city)}</span></li>`).join('')}</ol>
    <div id="postcard" class="postcard hidden"></div>
    <p class="small muted">${t.next ? `Следующая остановка — ${esc(t.next.city)}: ещё ${t.next.left} ${plural(t.next.left, 'партия', 'партии', 'партий')}. На каждой остановке открывается рубашка этой страны.` : 'Маршрут пройден — вы объехали весь свет!'}</p>
    <h3>Коллекция фигур</h3>
    <p class="small muted">После каждой партии — одна фигура (валет, дама или король) той колоды, которой вы играли. По 12 в каждой колоде, повторы не считаются.</p>
    <div id="figureDecks" class="figure-decks"></div>
    <h3>Альбом золотых карт · ${owned} из ${c.albumCards.length}</h3>
    <p class="small muted">В каждой раздаче в колоде спрятаны золотые карты — на одну меньше, чем игроков. Высокие карты золотые реже, джокеры — реже всех. Когда золотая лежит сверху, рубашка колоды золотеет — возьмите её из колоды, и карта попадёт в альбом. Повтор не добавляется.</p>
    <div id="albumGrid" class="album"></div>`;
  // Коллекция фигур по колодам: собранные — открыты, остальные — силуэтом.
  const figBox = $('figureDecks');
  for (const d of app.profile?.decks || []) {
    const have = new Set(c.figures?.[d.id] || []);
    const sec = document.createElement('details');
    sec.className = 'figure-deck';
    sec.innerHTML = `<summary><b>${esc(d.name)}</b> <span class="small muted">${have.size} из 12</span></summary><div class="album figs"></div>`;
    const g = sec.querySelector('.figs');
    for (const key of c.figureKeys || []) {
      const el = cardEl({ id: 'f' + d.id + key, suit: key[0], rank: Number(key.slice(1)) }, { deckId: d.id });
      if (!have.has(key)) el.classList.add('missing');
      g.appendChild(el);
    }
    if (have.size) sec.open = figBox.children.length === 0;
    figBox.appendChild(sec);
  }
  const grid = $('albumGrid');
  const SUIT = { S: 'S', H: 'H', D: 'D', C: 'C' };
  for (const key of c.albumCards) {
    const card = key[0] === 'J' ? { id: 'a' + key, joker: true, color: key === 'JR' ? 'red' : 'black' } : { id: 'a' + key, suit: SUIT[key[0]], rank: Number(key.slice(1)) };
    const el = cardEl(card);
    el.classList.add(c.album[key] ? 'gold' : 'missing');
    grid.appendChild(el);
  }
  if (m) $('petLevels').onclick = () => modals.petLevels(m);
  box.querySelectorAll('[data-postcard]').forEach(li => {
    li.onclick = () => { const pc = $('postcard'); pc.innerHTML = `<img src="/postcards/${li.dataset.postcard}.webp" alt="Открытка">`; pc.classList.remove('hidden'); };
  });
  box.querySelectorAll('[data-mascot]').forEach(b => {
    b.onclick = async () => {
      const r = await api('/api/mascot', { id: b.dataset.mascot }); if (!r.ok) return toast(r.error);
      renderCollect();
    };
  });
}

/** Профиль: лига, сезон и клуб. */
async function renderCompete() {
  const box = $('competeBox');
  if (!box) return;
  const c = await api('/api/compete');
  if (!c.ok) return;
  const s = c.season;
  const club = c.club;
  box.innerHTML = `<div class="compete-row">
      <div><span class="small muted">Рейтинг</span><b>${c.elo.games ? c.elo.elo : '—'}</b><span class="league l-${c.elo.league.id}">${esc(c.elo.league.name)}</span></div>
      <div class="grow"><span class="small muted">Сезон · уровень ${s.level} из 10</span>
        <div class="xpbar"><span style="width:${Math.min(100, s.points)}%"></span></div><span class="small muted">${s.points} очков сезона · ${s.games} партий</span></div>
    </div>
    <div class="club">${club ? `<div class="row wrap"><b class="grow">Клуб «${esc(club.name)}»</b><span class="small muted">код: <b class="code">${esc(club.code)}</b></span><button id="clubLeave" class="ghost danger">Выйти</button></div>
      <div class="small muted">Очки клуба в этом сезоне: <b>${club.points}</b> · ${club.members.map(m => `${esc(m.login)} (${m.season})`).join(', ')}</div>`
      : `<div class="row wrap"><b class="grow">Семейный клуб</b></div>
      <div class="row wrap"><input id="clubName" placeholder="Название нового клуба" maxlength="30"><button id="clubCreate">Создать</button></div>
      <div class="row wrap"><input id="clubCode" placeholder="Код клуба" maxlength="8"><button id="clubJoin">Вступить</button></div>`}</div>`;
  const reload = r => { if (!r.ok) return toast(r.error); renderCompete(); };
  if (club) $('clubLeave').onclick = async () => (await ask(`Выйти из клуба «${club.name}»?`, { ok: 'Выйти' })) && reload(await api('/api/club/leave', {}));
  else {
    $('clubCreate').onclick = async () => reload(await api('/api/club/create', { name: $('clubName').value }));
    $('clubJoin').onclick = async () => reload(await api('/api/club/join', { code: $('clubCode').value }));
  }
}

function renderDaily(c) {
  if (!c) return;
  app.calendar = c;
  $('dailyStreak').textContent = c.streak > 1 || c.claimed ? `серия: ${c.streak} ${plural(c.streak, 'день', 'дня', 'дней')}` : '';
  $('dailyWeek').innerHTML = c.week.map((d, i) => `<li class="${d.state}"><span>${i + 1}</span><b>+${d.xp}</b></li>`).join('');
  $('btnClaim').disabled = c.claimed;
  $('btnClaim').textContent = c.claimed ? 'Забрано' : `Забрать +${c.xp}`;
  $('dailyNote').textContent = c.claimed
    ? (c.streak >= 30 ? 'Месяц подряд — вы легенда стола. Завтра — снова награда.' : `Завтра — следующая награда. До «Месяца за столом»: ${c.toMonth} ${plural(c.toMonth, 'день', 'дня', 'дней')}.`)
    : 'Опыт для уровня. Седьмой день подряд — достижение и рубашка.';
}
const plural = (n, one, few, many) => {
  const a = n % 10, b = n % 100;
  return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many;
};
$('btnClaim').onclick = async () => {
  const r = await api('/api/daily/claim', {});
  if (!r.ok) return toast(r.error);
  renderDaily(r.calendar);
  if (!r.already) {
    play('unlock');
    notice(`<b>Награда дня: +${r.xp} опыта</b><div class="small muted">Серия: ${r.streak} ${plural(r.streak, 'день', 'дня', 'дней')}</div>`);
    for (const a of r.unlocked || []) setTimeout(() => notice(`<b>Достижение получено:</b> ${esc(a.name)}<div class="small muted">${esc(a.desc)}</div>`), 2500);
  }
};

function renderRecords(d) {
  if (!d) return;
  const row = (r, y) => `<div class="rec"><span class="grow">${esc(r.name)}</span>${r.value != null
    ? `<b>${r.value}</b><span class="small muted"> ${esc(r.unit)}</span><span class="who">${esc(r.login)}</span>`
    : `<span class="small muted">${y && y.value != null ? `вчера: ${y.value} · ${esc(y.login)}` : 'пока никто'}</span>`}</div>`;
  $('recordsList').innerHTML = d.today.map((r, i) => row(r, d.yesterday[i])).join('');
}
// ---------- одиночная игра: лестница и кампания ----------
async function loadSolo() {
  const s = await emit('solo');
  if (!s.ok) return;
  $('ladderInfo').textContent = s.ladderWins ? `пройдена ${s.ladderWins} ${plural(s.ladderWins, 'раз', 'раза', 'раз')}` : s.ladderBest ? `лучшая ступень: ${s.ladderBest}` : '';
  $('ladderSteps').innerHTML = [1, 2, 3, 4, 5].map(n => `<li class="${n < s.ladder ? 'done' : n === s.ladder ? 'today' : 'next'}"><b>${n}</b><span>${esc(app.profile?.botLevels?.find(l => l.level === n)?.name || '')}</span></li>`).join('');
  $('btnLadder').textContent = `Играть ступень ${s.ladder}`;
  $('campaignList').innerHTML = s.campaign.map(c => `<div class="stage ${c.done ? 'done' : c.open ? 'open' : 'locked'}">
      <span class="num">${c.done ? '✓' : c.n}</span>
      <div class="grow"><b>${esc(c.title)}</b>${c.chaos ? ' <span class="tag chaos">хаос</span>' : ''} <span class="small muted">· до ${c.target}</span>
        ${c.open ? `<div class="small muted">${esc(c.story)}</div>` : ''}</div>
      ${c.open ? `<button data-stage="${c.n}" class="${c.done ? '' : 'primary'}">${c.done ? 'Ещё раз' : 'Играть'}</button>` : ''}</div>`).join('');
  $('campaignList').querySelectorAll('[data-stage]').forEach(b => {
    b.onclick = async () => { const r = await emit('playCampaign', { stage: Number(b.dataset.stage) }); if (!r.ok) toast(r.error); };
  });
}
// ---------- праздники ----------
function renderEvent(e) {
  const b = $('eventBanner');
  b.classList.toggle('hidden', !e);
  document.body.classList.toggle('snow', !!e?.snow && !matchMedia('(prefers-reduced-motion: reduce)').matches);
  if (e) b.innerHTML = `<b>${esc(e.name)}</b> ${esc(e.text)}`;
  b.style.backgroundImage = e && (app.art?.events || []).includes(e.id) ? `linear-gradient(90deg, rgba(3,14,9,.85), rgba(3,14,9,.35)), url("/events/${e.id}.webp")` : '';
}

// ---------- задача дня ----------
async function loadPuzzleInfo() {
  const r = await api('/api/puzzle');
  const p = r.puzzle;
  if (!p) return;
  $('puzzleStreak').textContent = p.streak ? `серия: ${p.streak}` : p.solved ? `решено: ${p.solved}` : '';
  $('btnPuzzle').textContent = p.answered ? (p.answered.correct ? 'Решено! Посмотреть' : 'Посмотреть разбор') : 'Решить задачу';
  $('btnPuzzle').className = p.answered ? '' : 'primary';
}
$('btnPuzzle').onclick = () => modals.puzzle();

// ---------- кубок ----------
async function loadCups() {
  const r = await emit('cups');
  if (!r.ok) return;
  const box = $('cupList');
  box.innerHTML = r.cups.length ? r.cups.map(c => {
    const round = c.rounds[c.rounds.length - 1] || [];
    const myMatch = c.status === 'running' && round.some(m => m.mine && !m.winner);
    return `<div class="cup ${c.status}"><div class="row wrap"><b class="grow">${esc(c.name)}</b>
      <span class="small muted">${c.status === 'open' ? `набор ${c.players.length}/${c.size}` : c.status === 'running' ? 'идёт' : `победитель: ${esc(c.champion)}`}</span>
      ${c.status === 'open' && !c.joined ? `<button data-cup="join" data-id="${c.id}">Вступить</button>` : ''}
      ${c.status === 'open' && c.joined ? `<button data-cup="leave" data-id="${c.id}" class="ghost">${c.owner ? 'Отменить' : 'Выйти'}</button>` : ''}
      ${myMatch ? `<button data-cup="play" data-id="${c.id}" class="primary">Играть матч</button>` : ''}</div>
      ${c.rounds.length ? `<div class="bracket">${c.rounds.map(rd => `<div class="b-round">${rd.map(m => `<div class="b-match${m.mine ? ' mine' : ''}"><span class="${m.winner && m.winner === m.a ? 'w' : ''}">${esc(m.aLogin)}</span><span class="${m.winner && m.winner === m.b ? 'w' : ''}">${esc(m.bLogin)}</span></div>`).join('')}</div>`).join('')}</div>`
        : `<div class="small muted">${c.players.map(p => esc(p.login)).join(', ')}</div>`}</div>`;
  }).join('') : '<p class="small muted">Кубков пока нет — создайте первый и позовите родных.</p>';
  box.querySelectorAll('[data-cup]').forEach(b => {
    b.onclick = async () => {
      const ev = { join: 'cupJoin', leave: 'cupLeave', play: 'cupPlay' }[b.dataset.cup];
      const x = await emit(ev, { id: Number(b.dataset.id) });
      if (!x.ok) return toast(x.error);
      if (b.dataset.cup !== 'play') loadCups();
    };
  });
}
$('cupForm').onsubmit = async e => {
  e.preventDefault();
  const f = e.target;
  const r = await emit('cupCreate', { name: f.name.value, size: Number(f.size.value), clubOnly: f.clubOnly.checked });
  if (!r.ok) return toast(r.error);
  f.name.value = '';
  loadCups();
};

$('btnLadder').onclick = async () => { const r = await emit('playLadder'); if (!r.ok) toast(r.error); };
$('btnTutorial').onclick = () => modals.tutorial();
$('btnCreator').onclick = async () => { const r = await emit('playCreator'); if (!r.ok) toast(r.error); };
/** Испытание недели и расклад дня в лобби. */
async function loadChallenges() {
  const r = await api('/api/challenges');
  if (!r.ok) return;
  const w = r.weekly, d = r.daily;
  $('weeklyBox').innerHTML = `<div class="row"><span class="grow"><b>Испытание недели: ${esc(w.title)}</b><br><span class="small muted">${esc(w.desc)}. Два бота, до 500. Награда — ${w.prize} фишек${w.done ? ' (уже получена)' : ''}.</span></span>
    <button id="btnWeekly" class="${w.done ? 'ghost' : 'primary'}">${w.done ? 'Сыграть ещё' : 'Принять'}</button></div>`;
  $('dailyDealBox').innerHTML = `<div class="row"><span class="grow"><b>Расклад дня</b><br><span class="small muted">Одна и та же сдача у всех — один раунд против Мастера. Кто наберёт больше?${d.players ? ` Сыграли: ${d.players}.` : ''}</span></span>
    ${d.score == null ? '<button id="btnDaily" class="primary">Сыграть</button>' : d.score === 'playing' ? '<span class="small muted">начат — продолжите в «Моих партиях»</span>' : `<b class="score">${d.score}</b>`}</div>
    ${d.top.length ? `<ol class="daily-top small">${d.top.slice(0, 5).map(x => `<li>${esc(x.login)} — <b>${x.score}</b></li>`).join('')}</ol>` : ''}`;
  const cl = r.creator;
  if (cl && $('creatorLearn')) $('creatorLearn').textContent = cl.agree != null
    ? `Учится на партиях автора: угадывает его сброс в ${Math.round(cl.agree * 100)} % случаев. Следующее обучение — через ${cl.nextIn} ${cl.nextIn === 1 ? 'партию' : cl.nextIn < 5 ? 'партии' : 'партий'} автора.`
    : `Учится на партиях автора: запомнено ходов — ${cl.moves}, первое обучение через ${cl.nextIn} ${cl.nextIn === 1 ? 'партию' : cl.nextIn < 5 ? 'партии' : 'партий'} автора.`;
  $('btnWeekly').onclick = async () => { const x = await emit('playWeekly'); if (!x.ok) toast(x.error); };
  if ($('btnDaily')) $('btnDaily').onclick = async () => { const x = await emit('playDaily'); if (!x.ok) toast(x.error); };
}

const loadRecords = () => api('/api/records').then(r => r.ok && renderRecords(r));

// Быстрая игра: стол на двоих, бот выбранного уровня и сразу старт.
$('btnQuick').onclick = async () => {
  const level = Number($('quickLevel').value) || 3;
  localStorage.setItem('botLevel', level);
  for (const [ev, payload] of [['createRoom', { name: 'Быстрая игра', maxPlayers: 2 }], ['addBot', { level }], ['startGame', {}]]) {
    const r = await emit(ev, payload);
    if (!r.ok) return toast(r.error);
  }
};

$('createForm').onsubmit = async e => {
  e.preventDefault();
  const f = e.target;
  const r = await emit('createRoom', { name: f.name.value, maxPlayers: Number(f.maxPlayers.value), target: Number(f.target.value), chaos: f.chaos.checked, house: [...f.querySelectorAll('[name=house]:checked')].map(x => x.value), teams: f.teams.checked, marathon: Number(f.marathon.value) || 0 });
  if (!r.ok) toast(r.error);
};
/** Фото → квадрат 192×192 по центру, WebP (или JPEG, если браузер не умеет WebP), не больше 60 КБ. */
async function squarePhoto(file) {
  const img = await createImageBitmap(file);
  const side = Math.min(img.width, img.height);
  const c = document.createElement('canvas');
  c.width = c.height = 192;
  c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 192, 192);
  for (const q of [0.85, 0.7, 0.55, 0.4]) {
    let url = c.toDataURL('image/webp', q);
    if (!url.startsWith('data:image/webp')) url = c.toDataURL('image/jpeg', q);
    if (url.length * 0.75 < 60 * 1024) return url;
  }
  throw new Error('big');
}

// ---------- друзья ----------
const STATUS = f => (!f.online ? 'не в сети' : f.where ? (f.where.playing ? `играет: ${f.where.name}` : `за столом «${f.where.name}»`) : 'в сети');
function renderFriends() {
  const d = app.friends || { friends: [], recent: [] };
  const list = d.friends;
  const inRoom = app.room && !app.room.game;
  const row = (f, buttons) => `<div class="friend"><span class="grow">${playerHtml(f.login, f.flair)}${f.status ? `<div class="st${f.online ? ' on' : ''}">${esc(STATUS(f))}</div>` : ''}</span>${buttons}</div>`;
  const inc = list.filter(f => f.status === 'incoming'), fr = list.filter(f => f.status === 'friend'), out = list.filter(f => f.status === 'outgoing');
  fr.sort((a, b) => b.online - a.online);
  openModal(`<h2>Друзья</h2>
    <div class="row"><input id="friendLogin" placeholder="Логин друга" maxlength="40"><button id="friendAdd" class="primary">Добавить</button><button id="openTree" class="ghost">Семейное древо</button></div>
    ${inc.length ? `<h3>Заявки</h3>${inc.map(f => row(f, `<button data-f="accept" data-id="${f.id}" class="primary">Принять</button><button data-f="remove" data-id="${f.id}" class="ghost">Отклонить</button>`)).join('')}` : ''}
    <h3>Друзья (${fr.length})</h3>
    ${fr.length ? fr.map(f => row(f, `${app.h2h?.get(f.id) ? `<b class="score" title="Личные встречи: ваши победы : его победы">${app.h2h.get(f.id).wins} : ${app.h2h.get(f.id).losses}</b>` : ''}
      ${f.where?.open && !inRoom ? `<button data-f="join" data-room="${f.where.id}">К нему</button>` : ''}
      ${f.where?.playing && !app.room ? `<button data-f="watch" data-room="${f.where.id}" class="ghost">Смотреть</button>` : ''}
      ${!app.room && f.online && !f.where ? `<button data-f="play" data-id="${f.id}" class="primary" title="Стол на двоих и приглашение">Сыграть</button>` : ''}
      ${inRoom ? `<button data-f="invite" data-id="${f.id}" ${f.online ? '' : 'disabled title="Не в сети — отправьте ссылку"'}>Позвать</button>` : ''}
      <button data-f="remove" data-id="${f.id}" class="ghost danger" title="Удалить из друзей">✕</button>`)).join('') : '<p class="muted small">Пока никого. Добавьте по логину или из недавних соперников.</p>'}
    ${out.length ? `<h3>Ждут ответа</h3>${out.map(f => row({ ...f, status: '' }, `<button data-f="remove" data-id="${f.id}" class="ghost">Отозвать</button>`)).join('')}` : ''}
    ${d.recent.length ? `<h3>Недавние соперники</h3>${d.recent.map(f => row(f, `<button data-f="add" data-id="${f.id}">В друзья</button>`)).join('')}` : ''}
    <div class="row" style="margin-top:1rem;justify-content:flex-end"><button data-act="close">Закрыть</button></div>`, {}, 'friends');
  const add = async () => {
    const login = $('friendLogin').value.trim();
    if (!login) return;
    const r = await emit('friendAdd', { login });
    toast(r.ok ? (r.status === 'friend' ? `${r.login} теперь в друзьях` : `Заявка отправлена: ${r.login}`) : r.error);
  };
  $('friendAdd').onclick = add;
  $('openTree').onclick = () => modals.tree();
  $('friendLogin').onkeydown = e => { if (e.key === 'Enter') add(); };
  $('modalBody').querySelectorAll('[data-f]').forEach(b => {
    b.onclick = async () => {
      const id = Number(b.dataset.id);
      const name = list.find(f => f.id === id)?.login || '';
      if (b.dataset.f === 'remove' && list.find(f => f.id === id)?.status === 'friend' && !(await ask(`Удалить ${name} из друзей?`, { ok: 'Удалить' }))) return;
      if (b.dataset.f === 'join') { closeModal(); return joinRoom(b.dataset.room); }
      if (b.dataset.f === 'watch') { closeModal(); return watchRoom(b.dataset.room); }
      if (b.dataset.f === 'play') {
        const c = await emit('createRoom', { name: `${app.profile.user.login} и ${name}`.slice(0, 24), maxPlayers: 2 });
        if (!c.ok) return toast(c.error);
        const inv = await emit('inviteFriend', { id });
        toast(inv.ok ? (inv.via === 'telegram' ? `${name} не в сети — позвали через Telegram` : `${name} получил приглашение`) : inv.error);
        return closeModal();
      }
      const r = await emit({ accept: 'friendAccept', remove: 'friendRemove', invite: 'inviteFriend', add: 'friendAdd' }[b.dataset.f], { id });
      if (!r.ok) return toast(r.error);
      if (b.dataset.f === 'invite') toast(`${name} получил приглашение`);
    };
  });
}
function updateFriendsBadge() {
  const n = (app.friends?.friends || []).filter(f => f.status === 'incoming').length;
  $('friendsBadge').textContent = n;
  $('friendsBadge').classList.toggle('hidden', !n);
}

async function joinRoom(roomId) {
  const r = await emit('joinRoom', { roomId });
  if (!r.ok) toast(r.error);
}

// ---------- ожидание ----------
function renderWait(room) {
  $('waitTitle').textContent = room.name;
  $('inviteLink').value = `${location.origin}/?room=${room.id}&ref=${encodeURIComponent(app.profile?.user.login || '')}`;
  $('btnShareTg').href = `https://t.me/share/url?url=${encodeURIComponent($('inviteLink').value)}&text=${encodeURIComponent('Садись со мной за «Тысячу Благого»!')}`;
  // Внутри Telegram ссылку «поделиться» надо открывать средствами самого Telegram.
  $('btnShareTg').onclick = e => { if (tg?.openTelegramLink) { e.preventDefault(); tg.openTelegramLink($('btnShareTg').href); } };
  const list = $('waitMembers');
  list.replaceChildren();
  for (const m of room.members) {
    const li = document.createElement('li');
    li.innerHTML = `<span class="grow"></span>${m.bot ? `<span class="tag bot">бот · ${esc(levelName(m.level))}</span>` : ''}${m.id === room.hostId ? '<span class="tag">создатель</span>' : ''}${!m.online ? '<span class="tag off">не в сети</span>' : ''}`;
    li.querySelector('.grow').innerHTML = playerHtml(m.name, m.bot ? null : room.flair?.[m.id]);
    if (room.manager && m.id !== room.me) {
      const b = document.createElement('button');
      b.className = 'ghost danger';
      b.textContent = '✕';
      b.title = 'Убрать из-за стола';
      b.onclick = () => emit('removeMember', { memberId: m.id }).then(r => !r.ok && toast(r.error));
      li.appendChild(b);
    }
    list.appendChild(li);
  }
  const full = room.members.length >= room.maxPlayers;
  $('botControls').classList.toggle('hidden', !room.manager);
  $('btnAddBot').disabled = full;
  $('btnStart').classList.toggle('hidden', !room.manager);
  $('btnStart').disabled = room.members.length < 2;
  $('waitHint').textContent = room.manager ? `Игроков: ${room.members.length}/${room.maxPlayers}. Можно добавить ботов.` : 'Ждём, когда создатель стола начнёт игру.';
}
$('btnInviteFriends').onclick = () => modals.friends();
$('btnCopy').onclick = () => { navigator.clipboard?.writeText($('inviteLink').value); toast('Ссылка скопирована'); };
$('botLevel').onchange = e => localStorage.setItem('botLevel', e.target.value);
$('btnAddBot').onclick = () => emit('addBot', { level: Number($('botLevel').value) }).then(r => !r.ok && toast(r.error));
$('btnStart').onclick = () => emit('startGame').then(r => !r.ok && toast(r.error));
$('btnLeave').onclick = () => emit('leaveRoom').then(r => !r.ok && toast(r.error));

// ---------- чат ----------
function renderChat(room) {
  const log = $('chatLog');
  // Текст и голосовые вперемешку, по времени.
  const items = [...room.chat.map(m => ({ ...m, kind: 'text' })), ...(app.voices || []).filter(v => v.roomId === room.id).map(v => ({ ...v, kind: 'voice' }))]
    .sort((a, b) => (a.at || 0) - (b.at || 0));
  log.innerHTML = items.map(m => (m.kind === 'voice'
    ? `<div class="voice-msg"><b>${esc(m.from)}:</b> <audio controls preload="none" src="data:${esc(m.mime)};base64,${m.data}"></audio></div>`
    : `<div><b>${esc(m.name)}:</b> ${esc(m.text)}</div>`)).join('');
  log.scrollTop = log.scrollHeight;
  const open = !$('chat').classList.contains('hidden');
  if (open) app.chatSeen = room.chat.length + (app.voices || []).filter(v => v.roomId === room.id).length;
  const unread = room.chat.length + (app.voices || []).filter(v => v.roomId === room.id).length - app.chatSeen;
  $('chatBadge').textContent = unread;
  $('chatBadge').classList.toggle('hidden', unread <= 0);
}
$('btnChat').onclick = () => { $('chat').classList.toggle('hidden'); if (app.room) renderChat(app.room); };
$('chatClose').onclick = () => $('chat').classList.add('hidden');
$('chatForm').onsubmit = async e => {
  e.preventDefault();
  const t = $('chatText').value.trim();
  if (!t) return;
  $('chatText').value = '';
  const r = await emit('chat', { text: t });
  if (!r.ok) toast(r.error);
};

// ---------- игра ----------
const table = createTable({ emit, toast, openModal, levels: () => app.profile?.botLevels || [], album: () => app.profile?.album || {}, gestures: () => app.profile?.settings?.gestures !== false, api });

const LEFT_MESSAGES = {
  paused: 'Партия отложена — продолжить можно из «Моих партий»',
  removed: 'Вас убрали из-за стола (или заменили ботом)',
  deleted: 'Стол удалён',
  left: 'Вы вышли из-за стола',
};

// ---------- зритель ----------
async function watchRoom(roomId) {
  const r = await emit('watch', { roomId });
  if (!r.ok) return toast(r.error);
  app.chips = r.chips;
}
function onWatch(w) {
  if (app.room) return; // сам за столом — не зритель
  app.watching = w;
  $('scrGame').classList.add('watching');
  $('watchBar').classList.remove('hidden');
  show('scrGame');
  table.update(w);
  const g = w.game;
  $('watchChances').innerHTML = g.players.map((p, i) => `<span class="chance"><b>${esc(p.name)}</b> ${Math.round((w.chances[i] || 0) * 100)}%<i style="width:${Math.round((w.chances[i] || 0) * 100)}%"></i></span>`).join('');
  const sel = $('betForm').seat;
  const cur = sel.value;
  sel.innerHTML = g.players.map((p, i) => p.out ? '' : `<option value="${i}">${esc(p.name)} · коэф. ${Math.min(20, Math.max(1.1, Math.round((0.95 / Math.max(w.chances[i], 0.01)) * 10) / 10))}</option>`).join('');
  if (cur) sel.value = cur;
  $('betForm').classList.toggle('hidden', g.finished);
  $('betList').textContent = w.bets.length ? 'Ставки: ' + w.bets.map(b => `${b.login} → ${b.name}, ${b.stake} × ${b.odds}`).join('; ') : '';
  $('watchChips').textContent = app.chips != null ? `фишек: ${app.chips}` : '';
}
function stopWatching(silent) {
  if (!app.watching) return;
  app.watching = null;
  $('scrGame').classList.remove('watching');
  $('watchBar').classList.add('hidden');
  if (!silent) { emit('unwatch'); show('scrLobby'); renderLobby(); }
}
$('btnUnwatch').onclick = () => stopWatching();
$('betForm').onsubmit = async e => {
  e.preventDefault();
  const r = await emit('bet', { seat: Number(e.target.seat.value), stake: Number(e.target.stake.value) });
  if (!r.ok) return toast(r.error);
  app.chips = r.chips;
  $('watchChips').textContent = `фишек: ${r.chips}`;
  toast(`Ставка принята: ${r.bet.stake} фишек на ${r.bet.name}, коэф. ${r.bet.odds}`);
};

// ---------- реакции ----------
$('btnReact').onclick = () => {
  const box = $('reactPicker');
  box.innerHTML = (app.profile?.reactions || []).map(r => `<button class="ghost${r.unlocked ? '' : ' locked-btn'}" data-r="${r.id}" title="${r.unlocked ? '' : 'Откроется за достижение'}">${r.e}</button>`).join('');
  box.classList.toggle('hidden');
  box.querySelectorAll('[data-r]').forEach(b => {
    b.onclick = async () => {
      box.classList.add('hidden');
      const r = await emit('react', { id: b.dataset.r });
      if (!r.ok) toast(r.error);
    };
  });
};
function showReaction(m) {
  const target = m.seat >= 0 && app.room?.game?.you === m.seat ? $('mySeat') : document.querySelector(`.seat[data-seat="${m.seat}"]`) || $('arena');
  const r = target.getBoundingClientRect();
  // Реакция размером с аватар игрока и 5 секунд бегает по рамке его панели.
  const ava = target.querySelector('.acard, .ava, .avatar, img');
  const size = Math.max(56, Math.min(ava?.getBoundingClientRect().height || 72, 140, r.height, r.width / 2));
  const el = document.createElement('div');
  el.className = 'reaction big';
  el.style.setProperty('--rs', `${size}px`);
  el.innerHTML = `<span class="e">${m.e}</span><small>${esc(m.from)}</small>`;
  document.body.appendChild(el);
  const x0 = r.left + size / 2, x1 = r.right - size / 2, y0 = r.top + size / 2, y1 = r.bottom - size / 2;
  const at = (x, y) => ({ transform: `translate(${x}px, ${y}px) translate(-50%, -50%)` });
  const lap = [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
  const frames = [...lap, ...lap, at(x0, y0)];
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) el.animate([at((x0 + x1) / 2, (y0 + y1) / 2), at((x0 + x1) / 2, (y0 + y1) / 2)], { duration: 5000 });
  else el.animate(frames, { duration: 5000, easing: 'linear' });
  el.animate([{ opacity: 0 }, { opacity: 1, offset: .05 }, { opacity: 1, offset: .92 }, { opacity: 0 }], { duration: 5000, fill: 'forwards' });
  setTimeout(() => el.remove(), 5000);
}

/**
 * Новое достижение: значок вырастает на весь экран, держится и, уменьшаясь, улетает в вашу аватарку
 * (за столом — карточка у вашего имени, в лобби — кнопка «Профиль»). Несколько подряд — по очереди.
 */
const achQueue = [];
const ACH_MS = 5200; // вся анимация: вырастает ~0,8 с, держится крупно ~3 с, улетает ~1 с
window.__flyAchievement = a => flyAchievement(a); // для проверки анимации
function flyAchievement(a) {
  achQueue.push(a);
  if (achQueue.length === 1) nextAch();
}
function nextAch() {
  const a = achQueue[0];
  if (!a) return;
  const done = () => { achQueue.shift(); setTimeout(nextAch, 150); };
  const el = document.createElement('div');
  el.className = 'ach-fly';
  el.innerHTML = `<img src="/badges/${esc(a.id)}.webp" alt=""><b>${esc(a.name)}</b>`;
  const img = el.querySelector('img');
  img.onerror = () => img.replaceWith(Object.assign(document.createElement('span'), { className: 'ach-fly-icon', textContent: '🏆' }));
  document.body.appendChild(el);
  const visible = x => x && x.getClientRects().length && x.getBoundingClientRect().width > 0;
  const target = [document.querySelector('#myInfo .acard'), document.querySelector('#scrLobby:not(.hidden) [data-open="profile"]'), document.querySelector('.screen:not(.hidden) [data-open="profile"]')].find(visible);
  const r = target?.getBoundingClientRect();
  const vw = innerWidth, vh = innerHeight;
  const size = Math.min(vw, vh) * 0.88;
  const to = r ? `translate(${r.left + r.width / 2 - vw / 2}px, ${r.top + r.height / 2 - vh / 2}px) scale(${Math.max(0.06, Math.min(r.width, r.height) / size)})` : 'translate(0, -45vh) scale(.05)';
  el.style.setProperty('--sz', `${size}px`);
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { setTimeout(() => { el.remove(); done(); }, 1600); return; }
  const dim = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'ach-dim' }));
  dim.animate([{ opacity: 0 }, { opacity: 1, offset: 0.1 }, { opacity: 1, offset: 0.75 }, { opacity: 0, offset: 0.9 }, { opacity: 0 }], { duration: ACH_MS, fill: 'forwards' }).onfinish = () => dim.remove();
  const anim = el.animate([
    { transform: 'scale(.2)', opacity: 0 },
    { transform: 'scale(1.06)', opacity: 1, offset: 0.11 },
    { transform: 'scale(1)', opacity: 1, offset: 0.16 },
    { transform: 'scale(1)', opacity: 1, offset: 0.77 }, // крупно держится ~3 секунды
    { transform: to, opacity: 0.9, offset: 0.98 },
    { transform: to, opacity: 0 },
  ], { duration: ACH_MS, easing: 'cubic-bezier(.3,.7,.3,1)', fill: 'forwards' });
  anim.onfinish = () => {
    el.remove();
    if (target) { target.classList.add('ach-hit'); setTimeout(() => target.classList.remove('ach-hit'), 700); }
    done();
  };
}

/** За чужим столом — оформление хозяина (колода, рубашка, сукно), если игрок не выбрал «всегда своё». */
function applyRoomStyle(room, joined = false) {
  const mine = app.profile?.settings || {};
  const guest = !!(room?.style && room.hostId !== room.me);
  const useHost = guest && !mine.ownStyle;
  const want = useHost ? { ...mine, ...Object.fromEntries(Object.entries(room.style).filter(([, v]) => v)) } : mine;
  const key = JSON.stringify([want.deck, want.back, want.table]);
  if (key !== app.styleKey) { app.styleKey = key; applySettings(want); }
  if (joined && useHost) toast(`Стол оформлен как у ${room.hostName || 'хозяина'}. Своё оформление — в «Оформлении».`);
}

function onRoom(room, reason) {
  const wasIn = !!app.room;
  app.room = room;
  if (room) stopWatching(true);
  if (!room) {
    applyRoomStyle(null);
    $('chat').classList.add('hidden');
    closeModal();
    if (wasIn) toast(LEFT_MESSAGES[reason] || 'Вы больше не за столом');
    show('scrLobby');
    renderLobby();
    loadSolo();
    loadCups();
    loadChallenges();
    return;
  }
  if (!wasIn) app.chatSeen = room.chat.length;
  applyRoomStyle(room, !wasIn);
  renderChat(room);
  if (room.game && room.game.you != null) {
    $('btnPause').classList.toggle('hidden', !room.manager || room.game.finished);
    show('scrGame');
    table.update(room);
  } else {
    show('scrWait');
    renderWait(room);
  }
}

// ---------- соединение ----------
function connect() {
  $('loadingText').textContent = 'Подключение…';
  app.socket?.disconnect();
  // eslint-disable-next-line no-undef
  const socket = io({ transports: ['websocket', 'polling'], auth: app.token ? { token: app.token } : {} });
  app.socket = socket;
  // Сервер обновился, пока страница была открыта, — перезагрузиться с новым кодом (партия хранится на сервере).
  socket.on('build', b => {
    if (app.build && app.build !== b) location.reload();
    app.build = b;
  });
  socket.on('connect', async () => {
    $('loading').classList.add('hidden');
    emit('friends').then(r => { if (r.ok) { app.friends = r; updateFriendsBadge(); } });
    loadRecords();
    loadSolo();
    loadCups();
    loadChallenges();
    loadPuzzleInfo();
    if (!app.room) show('scrLobby');
    const roomId = new URLSearchParams(location.search).get('room');
    if (roomId) {
      history.replaceState(null, '', '/');
      const r = await emit('joinRoom', { roomId });
      if (!r.ok) toast(r.error);
    }
  });
  socket.on('disconnect', reason => {
    if (reason === 'io client disconnect') return;
    useSadPet();
    $('loadingText').textContent = 'Связь потеряна, переподключаемся…';
    $('loading').classList.remove('hidden');
  });
  socket.on('connect_error', err => {
    if (err.message === 'unauthorized') { socket.disconnect(); $('loading').classList.add('hidden'); show('scrAuth'); }
  });
  socket.on('lobby', list => { app.lobby = list; if (!app.room) renderLobby(); });
  socket.on('records', renderRecords);
  socket.on('room', onRoom);
  socket.on('watch', onWatch);
  socket.on('reaction', showReaction);
  socket.on('myGames', list => { app.myGames = list; if (!app.room) renderMyGames(); });
  socket.on('notice', n => { play('unlock'); notice(esc(n.text)); api('/api/notices/seen', { upTo: n.id }); });
  socket.on('friends', d => { app.friends = d; updateFriendsBadge(); if (app.modal === 'friends') renderFriends(); });
  socket.on('friendRequest', f => { play('unlock'); notice(`<b>${esc(f.login)}</b> хочет добавить вас в друзья. Откройте «Друзья», чтобы ответить.`); emit('friends').then(r => { if (r.ok) { app.friends = r; updateFriendsBadge(); } }); });
  socket.on('invite', async inv => {
    play('unlock');
    if (await ask(`${inv.from} зовёт вас за стол «${inv.roomName}». Присоединиться?`, { ok: 'Присоединиться' })) joinRoom(inv.roomId);
  });
  // Голосовое за столом: в чат и короткое уведомление.
  socket.on('voice', v => {
    const roomId = app.room?.id || app.watching?.id;
    app.voices = [...(app.voices || []), { ...v, roomId }].slice(-12);
    if (v.from !== app.profile?.user.login) toast(`🎤 ${v.from}: голосовое — откройте чат`);
    if (app.room) renderChat(app.room);
  });
  // Комментарии зрителей видны другим зрителям сразу.
  socket.on('comment', c => {
    const log = $('commentLog');
    log.insertAdjacentHTML('beforeend', `<div><b>${esc(c.from)}:</b> ${esc(c.text)}</div>`);
    while (log.children.length > 6) log.firstElementChild.remove();
  });
  // Бот-тренер: разбор сбросов после раунда.
  socket.on('coach', c => {
    const SU = { S: '♠', H: '♥', D: '♦', C: '♣' }, RK = { 1: 'Т', 11: 'В', 12: 'Д', 13: 'К' };
    const nm = card => (card.joker ? 'джокер' : `${RK[card.rank] || card.rank}${SU[card.suit]}`);
    notice(`<b>Тренер, раунд ${c.round}:</b> ${c.tips.map(t => `вместо <b>${esc(nm(t.chosen))}</b> лучше было сбросить <b>${esc(nm(t.best))}</b>`).join('; ')}.
      <div class="small muted">Оценка Гроссмейстера по тому, что было видно на столе. Выключается в «Оформлении».</div>`);
  });
  socket.on('unlocked', a => {
    play('unlock');
    flyAchievement(a);
    notice(`<b>Достижение получено:</b> ${esc(a.name)}<div class="small muted">${esc(a.desc)}</div>`);
  });
}

// ---------- старт ----------
(async () => {
  if (tg) {
    const t = await api('/api/telegram', { initData: tg.initData });
    if (t.ok && t.user) { app.token = t.token; setProfile(t); connect(); return; }
    $('tgHint').classList.remove('hidden');
    $('tgCreate').classList.remove('hidden');
    $('tgPromo').classList.add('hidden');
    if (t.suggestedLogin) { $('authForm').login.value = t.suggestedLogin.slice(0, 20); $('tgLogin').value = t.suggestedLogin.slice(0, 20); }
    if (!t.ok) toast(t.error);
    $('loading').classList.add('hidden');
    show('scrAuth');
    return;
  }
  const r = await api('/api/me');
  if (r.bot) $('tgJoin').href = `https://t.me/${r.bot}`;
  if (r.ok && r.user) { setProfile(r); connect(); }
  else { $('loading').classList.add('hidden'); show('scrAuth'); }
})();

// Звание и талисман у имени раскрываются по нажатию: путь всех уровней.
document.addEventListener('click', e => {
  const r = e.target.closest('[data-rank]');
  if (r) { e.stopPropagation(); return modals.rankPath(Number(r.dataset.rank), r.dataset.xp === '' ? null : Number(r.dataset.xp), Number(r.dataset.games) || 0); }
  const pl = e.target.closest('[data-player]');
  if (pl && !e.target.closest('[data-pet]')) { e.stopPropagation(); return modals.player(pl.dataset.player); }
  const p = e.target.closest('[data-pet]');
  if (p) { e.stopPropagation(); modals.petLevels({ id: p.dataset.pet, level: Number(p.dataset.petLevel) }); }
}, true);

// Комментарий зрителя.
$('commentForm').onsubmit = async e => {
  e.preventDefault();
  const t = e.target.text.value.trim();
  if (!t) return;
  const r = await emit('comment', { text: t });
  if (!r.ok) return toast(r.error);
  e.target.text.value = '';
};

// Голосовое: удерживать кнопку — запись (до 10 секунд), отпустить — отправить.
{
  let rec = null, chunks = [], timer = null, startedAt = 0;
  const stop = () => { if (rec && rec.state === 'recording') rec.stop(); clearTimeout(timer); $('btnVoice').classList.remove('rec'); };
  $('btnVoice').addEventListener('pointerdown', async e => {
    e.preventDefault();
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return toast('Запись голоса здесь не поддерживается');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find(m => MediaRecorder.isTypeSupported?.(m)) || '';
      rec = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 24000 } : { audioBitsPerSecond: 24000 });
      chunks = [];
      rec.ondataavailable = ev => chunks.push(ev.data);
      rec.onstop = async () => {
        stream.getTracks().forEach(t => t.stop());
        if (Date.now() - startedAt < 600) return toast('Удерживайте кнопку, пока говорите');
        const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
        const data = await new Promise(res => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.readAsDataURL(blob); });
        const r = await emit('voice', { data, mime: blob.type });
        if (!r.ok) toast(r.error);
      };
      rec.start();
      startedAt = Date.now();
      $('btnVoice').classList.add('rec');
      timer = setTimeout(stop, 10_000);
    } catch { toast('Нет доступа к микрофону'); }
  });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) $('btnVoice').addEventListener(ev, stop);
}

// Ставка на себя перед партией.
$('selfBetForm').onsubmit = async e => {
  e.preventDefault();
  const r = await emit('betSelf', { stake: Number(e.target.stake.value) });
  if (!r.ok) return toast(r.error);
  if (app.profile) app.profile.chips = r.chips;
  toast(`Ставка принята. Осталось ${r.chips} фишек`);
};
