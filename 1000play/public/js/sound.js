// Звуки синтезируются Web Audio — без файлов.
let ctx = null;
let enabled = true;

export const setSound = on => { enabled = !!on; };
export const soundOn = () => enabled;

function tone(freq, start, dur, { type = 'sine', gain = 0.15 } = {}) {
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.value = freq;
  g.gain.setValueAtTime(0, ctx.currentTime + start);
  g.gain.linearRampToValueAtTime(gain, ctx.currentTime + start + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + start + dur);
  o.connect(g).connect(ctx.destination);
  o.start(ctx.currentTime + start);
  o.stop(ctx.currentTime + start + dur + 0.05);
}

function noise(start, dur, gain = 0.12) {
  const len = Math.floor(ctx.sampleRate * dur);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3;
  const src = ctx.createBufferSource();
  const f = ctx.createBiquadFilter();
  const g = ctx.createGain();
  f.type = 'highpass'; f.frequency.value = 1800;
  g.gain.value = gain;
  src.buffer = buf;
  src.connect(f).connect(g).connect(ctx.destination);
  src.start(ctx.currentTime + start);
}

// Звуковые наборы: классика (по умолчанию), казино (фишки и колокольчик), ретро (8 бит).
const PACKS = {
  classic: {
    card: () => noise(0, 0.08),
    deal: () => { for (let i = 0; i < 4; i++) noise(i * 0.06, 0.07, 0.08); },
    meld: () => { tone(523, 0, 0.18); tone(659, 0.08, 0.22); },
    turn: () => { tone(784, 0, 0.15, { gain: 0.1 }); tone(1047, 0.12, 0.25, { gain: 0.1 }); },
    error: () => tone(160, 0, 0.25, { type: 'square', gain: 0.05 }),
    win: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.1, 0.35, { gain: 0.12 })),
    unlock: () => { tone(880, 0, 0.2, { type: 'triangle' }); tone(1320, 0.1, 0.3, { type: 'triangle' }); },
  },
  casino: {
    card: () => { noise(0, 0.05, 0.1); tone(2400, 0, 0.04, { type: 'triangle', gain: 0.04 }); },
    deal: () => { for (let i = 0; i < 5; i++) { noise(i * 0.05, 0.05, 0.07); tone(2600 + i * 120, i * 0.05, 0.03, { type: 'triangle', gain: 0.03 }); } },
    meld: () => { for (let i = 0; i < 3; i++) tone(3200 - i * 300, i * 0.04, 0.06, { type: 'triangle', gain: 0.06 }); },
    turn: () => { tone(1568, 0, 0.4, { type: 'sine', gain: 0.09 }); tone(2093, 0, 0.5, { type: 'sine', gain: 0.05 }); },
    error: () => tone(220, 0, 0.2, { type: 'sawtooth', gain: 0.04 }),
    win: () => { for (let i = 0; i < 10; i++) tone(2000 + (i % 3) * 400, i * 0.06, 0.08, { type: 'triangle', gain: 0.06 }); [784, 988, 1175, 1568].forEach((f, i) => tone(f, 0.6 + i * 0.08, 0.4, { gain: 0.1 })); },
    unlock: () => { tone(1760, 0, 0.5, { gain: 0.08 }); tone(2637, 0.05, 0.5, { gain: 0.05 }); },
  },
  retro: {
    card: () => tone(660, 0, 0.05, { type: 'square', gain: 0.05 }),
    deal: () => { for (let i = 0; i < 4; i++) tone(440 + i * 110, i * 0.05, 0.05, { type: 'square', gain: 0.05 }); },
    meld: () => { tone(523, 0, 0.08, { type: 'square', gain: 0.06 }); tone(784, 0.08, 0.12, { type: 'square', gain: 0.06 }); },
    turn: () => { tone(988, 0, 0.08, { type: 'square', gain: 0.05 }); tone(1319, 0.08, 0.12, { type: 'square', gain: 0.05 }); },
    error: () => { tone(196, 0, 0.1, { type: 'square', gain: 0.05 }); tone(147, 0.1, 0.15, { type: 'square', gain: 0.05 }); },
    win: () => [523, 659, 784, 1047, 784, 1047].forEach((f, i) => tone(f, i * 0.09, 0.12, { type: 'square', gain: 0.06 })),
    unlock: () => [1047, 1319, 1568, 2093].forEach((f, i) => tone(f, i * 0.06, 0.08, { type: 'square', gain: 0.05 })),
  },
};
export const SOUND_PACKS = [{ id: 'classic', name: 'Классика' }, { id: 'casino', name: 'Казино' }, { id: 'retro', name: 'Ретро 8 бит' }];
let pack = 'classic';
export const setSoundPack = id => { pack = PACKS[id] ? id : 'classic'; };

export function play(name) {
  if (!enabled) return;
  try {
    ctx ||= new AudioContext();
    if (ctx.state === 'suspended') ctx.resume();
    PACKS[pack][name]?.();
  } catch { /* звук недоступен */ }
}
