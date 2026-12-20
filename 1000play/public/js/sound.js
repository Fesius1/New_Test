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

const SOUNDS = {
  card: () => noise(0, 0.08),
  deal: () => { for (let i = 0; i < 4; i++) noise(i * 0.06, 0.07, 0.08); },
  meld: () => { tone(523, 0, 0.18); tone(659, 0.08, 0.22); },
  turn: () => { tone(784, 0, 0.15, { gain: 0.1 }); tone(1047, 0.12, 0.25, { gain: 0.1 }); },
  error: () => tone(160, 0, 0.25, { type: 'square', gain: 0.05 }),
  win: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.1, 0.35, { gain: 0.12 })),
  unlock: () => { tone(880, 0, 0.2, { type: 'triangle' }); tone(1320, 0.1, 0.3, { type: 'triangle' }); },
};

export function play(name) {
  if (!enabled) return;
  try {
    ctx ||= new AudioContext();
    if (ctx.state === 'suspended') ctx.resume();
    SOUNDS[name]?.();
  } catch { /* звук недоступен */ }
}
