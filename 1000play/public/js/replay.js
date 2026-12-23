// Просмотр реплея партии: кадр на каждый ход, все руки открыты.
import { cardEl } from './cards.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Карта по id: «0D8» — колода 0, бубны, 8; «J1» — джокер (нечётный — красный). */
export function cardFromId(id) {
  if (id[0] === 'J') return { id, joker: true, suit: null, rank: 0, color: Number(id.slice(1)) % 2 ? 'red' : 'black' };
  return { id, suit: id[1], rank: Number(id.slice(2)), joker: false };
}
const row = (ids, cls) => {
  const box = document.createElement('div');
  box.className = 'rp-cards ' + (cls || '');
  for (const s of (ids || '').split(',').filter(Boolean)) {
    const [id, as] = s.split(':');
    box.appendChild(cardEl(cardFromId(id), { as: as ? Number(as) : null }));
  }
  return box;
};

/** Открыть реплей в контейнере host (модальное окно). */
export function mountReplay(host, data) {
  let i = 0, timer = null;
  host.innerHTML = `<h2>Реплей: ${esc(data.name)}</h2>
    <div class="rp-head"><span id="rpInfo"></span><span id="rpLog" class="small muted"></span></div>
    <div id="rpBoard" class="rp-board"></div>
    <div class="rp-controls">
      <button data-rp="first" title="К началу">⏮</button><button data-rp="prev" title="Назад">◀</button>
      <button data-rp="play" class="primary" title="Воспроизвести">▶</button>
      <button data-rp="next" title="Вперёд">▶︎▶︎</button><button data-rp="last" title="К концу">⏭</button>
      <input id="rpSlider" type="range" min="0" max="${data.frames.length - 1}" value="0" aria-label="Ход">
    </div>
    <div class="row" style="margin-top:1rem;justify-content:flex-end"><button data-act="close">Закрыть</button></div>`;
  const $ = s => host.querySelector(s);
  function draw() {
    const f = data.frames[i];
    $('#rpSlider').value = i;
    $('#rpInfo').innerHTML = `Раунд <b>${f.r}</b> · ход <b>${esc(data.players[f.t]?.name)}</b>${f.m ? ` · хаос` : ''} · кадр ${i + 1}/${data.frames.length}`;
    $('#rpLog').textContent = f.log || '';
    const board = $('#rpBoard');
    board.replaceChildren();
    data.players.forEach((p, s) => {
      const seat = document.createElement('div');
      seat.className = 'rp-seat' + (s === f.t && !f.over ? ' lit' : '');
      seat.innerHTML = `<div class="rp-name"><b>${esc(p.name)}</b>${p.bot ? ' <span class="tag bot">бот</span>' : ''}<span class="grow"></span><b>${f.tot[s]}</b></div>`;
      seat.appendChild(row(f.h[s], 'hand-row'));
      const melds = document.createElement('div');
      melds.className = 'rp-melds';
      for (const m of f.ml.filter(x => x[0] === s && !x[2])) melds.appendChild(row(m[3], 'meld-row'));
      seat.appendChild(melds);
      board.appendChild(seat);
    });
    const center = document.createElement('div');
    center.className = 'rp-center';
    center.innerHTML = `<span class="small muted">Мост · колода ${f.k}${f.ml.some(x => x[2]) ? ` · закрыто сетов: ${f.ml.filter(x => x[2]).length}` : ''}</span>`;
    center.appendChild(row(f.b, 'bridge-row'));
    board.appendChild(center);
  }
  const go = n => { i = Math.max(0, Math.min(data.frames.length - 1, n)); draw(); };
  const stop = () => { clearInterval(timer); timer = null; $('[data-rp="play"]').textContent = '▶'; };
  host.querySelectorAll('[data-rp]').forEach(b => {
    b.onclick = () => {
      const a = b.dataset.rp;
      if (a === 'play') {
        if (timer) return stop();
        b.textContent = '❚❚';
        timer = setInterval(() => { if (i >= data.frames.length - 1) stop(); else go(i + 1); }, 900);
        return;
      }
      stop();
      go({ first: 0, prev: i - 1, next: i + 1, last: data.frames.length - 1 }[a]);
    };
  });
  $('#rpSlider').oninput = e => { stop(); go(Number(e.target.value)); };
  draw();
  return stop;
}
