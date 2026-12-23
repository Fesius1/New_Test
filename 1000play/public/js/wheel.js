// Колесо фортуны: игрок подснимает колоду перед сдачей — сколько карт сверху уйдёт под низ (1…size−1).
// Число выпадает случайно при вращении; колоду перед этим уже перетасовал сервер, так что игрок
// отвечает за раздачу, но подстроить её не может.

const NS = 'http://www.w3.org/2000/svg';
let open = null;

/** Показать колесо. onCut(n) вызывается, когда колесо остановилось. Повторный вызов с тем же key ничего не делает. */
export function showCutWheel({ key, max, seconds = 30, onCut }) {
  if (open?.key === key) return;
  closeCutWheel();
  const box = document.createElement('div');
  box.className = 'cut-overlay';
  box.innerHTML = `<div class="cut-card" role="dialog" aria-label="Подснять колоду">
    <h2>Подснимите колоду</h2>
    <p class="small muted">Колода перетасована. Крутите колесо — столько карт сверху уйдёт под низ. Раздача на вашей совести!</p>
    <div class="cut-wheel-wrap"><div class="cut-pointer"></div><svg class="cut-wheel" viewBox="-110 -110 220 220"></svg><b class="cut-num">?</b></div>
    <div class="row cut-actions"><button class="primary" data-spin>Крутить!</button><span class="small muted" data-left></span></div>
  </div>`;
  document.body.appendChild(box);
  const svg = box.querySelector('svg');
  const seg = 360 / max;
  const COLORS = ['#7a1622', '#0f4a2e', '#1d3b7a', '#6b4a10'];
  for (let i = 0; i < max; i++) {
    const a0 = (i * seg - 90) * Math.PI / 180, a1 = ((i + 1) * seg - 90) * Math.PI / 180;
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', `M0 0 L${100 * Math.cos(a0)} ${100 * Math.sin(a0)} A100 100 0 0 1 ${100 * Math.cos(a1)} ${100 * Math.sin(a1)} Z`);
    p.setAttribute('fill', COLORS[i % 4]);
    svg.appendChild(p);
  }
  // Подписи — поверх всех секторов, иначе соседние секторы их перекрывают.
  for (let i = 0; i < max; i++) {
    const n = i + 1;
    if (n === 1 || n % 10 === 0) {
      const mid = ((i + 0.5) * seg - 90) * Math.PI / 180;
      const t = document.createElementNS(NS, 'text');
      t.setAttribute('x', 84 * Math.cos(mid)); t.setAttribute('y', 84 * Math.sin(mid) + 3);
      t.setAttribute('text-anchor', 'middle'); t.setAttribute('class', 'cut-label');
      t.textContent = n;
      svg.appendChild(t);
    }
  }
  const ring = document.createElementNS(NS, 'circle');
  ring.setAttribute('r', 100); ring.setAttribute('class', 'cut-ring');
  svg.appendChild(ring);
  const hub = document.createElementNS(NS, 'circle');
  hub.setAttribute('r', 30); hub.setAttribute('class', 'cut-hub');
  svg.appendChild(hub);

  const btn = box.querySelector('[data-spin]');
  const left = box.querySelector('[data-left]');
  const num = box.querySelector('.cut-num');
  const until = Date.now() + seconds * 1000;
  const tick = setInterval(() => {
    const s = Math.max(0, Math.ceil((until - Date.now()) / 1000));
    left.textContent = `ещё ${s} с — потом подснимем за вас`;
  }, 250);
  let spun = false;
  btn.onclick = () => {
    if (spun) return;
    spun = true;
    btn.disabled = true;
    const n = 1 + Math.floor(Math.random() * max);
    // Сектор n должен оказаться под указателем сверху: поворачиваем колесо назад на его середину плюс несколько оборотов.
    const target = 360 * 6 - ((n - 0.5) * seg);
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    svg.style.transition = reduce ? 'none' : 'transform 4.2s cubic-bezier(.12,.75,.12,1)';
    svg.style.transform = `rotate(${target}deg)`;
    const shown = setInterval(() => { num.textContent = 1 + Math.floor(Math.random() * max); }, 70);
    setTimeout(() => {
      clearInterval(shown);
      num.textContent = n;
      num.classList.add('done');
      left.textContent = `подснимаем ${n} ${n % 10 === 1 && n % 100 !== 11 ? 'карту' : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'карты' : 'карт'}…`;
      setTimeout(() => { closeCutWheel(); onCut(n); }, 1100);
    }, reduce ? 300 : 4300);
  };
  open = { key, box, tick };
}

export function closeCutWheel() {
  if (!open) return;
  clearInterval(open.tick);
  open.box.remove();
  open = null;
}
