// Анимации побед: короткий праздник на холсте поверх стола. Эффект выбирается в «Оформлении».
// Конфетти — у всех; фейерверк открывается достижением «Десятка», золотой дождь — «Мастер кантраме».
export const EFFECTS = [
  { id: 'confetti', name: 'Конфетти' },
  { id: 'fireworks', name: 'Фейерверк', achievement: 'wins_10' },
  { id: 'gold', name: 'Золотой дождь', achievement: 'kantrame_10' },
  { id: 'off', name: 'Без анимации' },
];
let current = 'confetti';
export const setEffect = id => { current = EFFECTS.some(e => e.id === id) ? id : 'confetti'; };

const COLORS = ['#e3b341', '#c8102e', '#f4ecd8', '#3fb5b0', '#a66be8', '#58c27d'];

/** Праздник: strength 1 — закрытие раунда, 2 — кантраме или победа в партии. */
export function celebrate(strength = 1, effect = current) {
  if (effect === 'off' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const c = document.createElement('canvas');
  c.className = 'fx';
  c.width = innerWidth * devicePixelRatio; c.height = innerHeight * devicePixelRatio;
  document.body.appendChild(c);
  const g = c.getContext('2d');
  g.scale(devicePixelRatio, devicePixelRatio);
  const W = innerWidth, H = innerHeight, parts = [];
  const n = (effect === 'fireworks' ? 90 : 130) * strength;
  const burst = (x, y, count, speed) => {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2, v = speed * (0.4 + Math.random() * 0.8);
      parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 1, color: COLORS[i % COLORS.length], size: 2 + Math.random() * 2.5, spin: 0, kind: 'spark' });
    }
  };
  if (effect === 'fireworks') {
    for (let k = 0; k < 2 + strength * 2; k++) setTimeout(() => burst(W * (0.2 + Math.random() * 0.6), H * (0.15 + Math.random() * 0.35), n / 3, 6), k * 320);
  } else {
    for (let i = 0; i < n; i++) {
      parts.push({
        x: Math.random() * W, y: -20 - Math.random() * H * 0.4, vx: (Math.random() - 0.5) * 2, vy: 2 + Math.random() * 3,
        life: 1, size: 5 + Math.random() * 6, spin: Math.random() * 6, kind: effect === 'gold' ? 'coin' : 'paper',
        color: effect === 'gold' ? (Math.random() < 0.5 ? '#e3b341' : '#c9a13b') : COLORS[i % COLORS.length],
      });
    }
  }
  const t0 = performance.now();
  (function frame(t) {
    g.clearRect(0, 0, W, H);
    for (const p of parts) {
      p.x += p.vx; p.y += p.vy;
      if (p.kind === 'spark') { p.vy += 0.08; p.vx *= 0.985; p.life -= 0.012; } else { p.vy += 0.03; p.spin += 0.1; if (t - t0 > 2600) p.life -= 0.02; }
      if (p.life <= 0) continue;
      g.globalAlpha = Math.max(0, p.life);
      g.fillStyle = p.color;
      if (p.kind === 'paper') { g.save(); g.translate(p.x, p.y); g.rotate(p.spin); g.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2); g.restore(); }
      else if (p.kind === 'coin') { g.beginPath(); g.ellipse(p.x, p.y, p.size / 2, (p.size / 2) * Math.abs(Math.cos(p.spin)), 0, 0, Math.PI * 2); g.fill(); }
      else { g.beginPath(); g.arc(p.x, p.y, p.size, 0, Math.PI * 2); g.fill(); }
    }
    if (t - t0 < 4200 && parts.some(p => p.life > 0)) requestAnimationFrame(frame); else c.remove();
  })(t0);
}
