// Pruebas del detector con audio sintético. Ejecutar: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SnoreDetector } from '../detector.js';

const SR = 16000;

// Biquad RBJ (igual que BiquadFilterNode)
function biquad(type, f0, q = Math.SQRT1_2) {
  const w = 2 * Math.PI * f0 / SR, c = Math.cos(w), a = Math.sin(w) / (2 * q);
  let b0, b1, b2;
  if (type === 'lp') { b0 = (1 - c) / 2; b1 = 1 - c; b2 = (1 - c) / 2; }
  else { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = (1 + c) / 2; }
  const a0 = 1 + a, a1 = -2 * c, a2 = 1 - a;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return (x) => { const y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0; x2 = x1; x1 = x; y2 = y1; y1 = y; return y; };
}

// Generador pseudoaleatorio reproducible
function rng(seed) { return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }; }

function correr(señal, segundos, sens = 'media') {
  const hp = biquad('hp', 70), lp = biquad('lp', 900);
  const det = new SnoreDetector({ sensibilidad: sens });
  const fl = SR * 0.05;
  let eR = 0, eF = 0, n = 0, fr = 0, onset = null, eventos = 0;
  for (let i = 0; i < SR * segundos; i++) {
    const x = señal(i / SR);
    const f = lp(hp(x));
    eR += x * x; eF += f * f; n++;
    if (n === fl) {
      const r = det.push(10 * Math.log10(eF / n + 1e-12), eF / (eR + 1e-12), fr++ * 0.05);
      if (r?.evento) eventos++;
      if (r?.onset != null && onset === null) onset = r.onset;
      eR = eF = n = 0;
    }
  }
  return { onset, eventos };
}

// Ruido de habitación: ruido blanco suave
const fondo = (rand, amp = 0.002) => () => (rand() * 2 - 1) * amp;

// Ronquido: fundamental grave (~90 Hz) con armónicos, envolvente suave, de dur s
function ronquido(t, dur, amp, f0 = 90) {
  if (t < 0 || t > dur) return 0;
  const env = Math.sin(Math.PI * t / dur) ** 0.7;
  let s = 0;
  for (let h = 1; h <= 6; h++) s += Math.sin(2 * Math.PI * f0 * h * t) / h;
  return s * env * amp;
}

function escenaRonquidos({ desde, periodo = 4, jitter = 0.5, dur = 1.2, amp = 0.05, seed = 1 }) {
  const rand = rng(seed), ruido = fondo(rng(seed + 7));
  const inicios = [];
  for (let t = desde; t < 3600; t += periodo + (rand() * 2 - 1) * jitter) inicios.push(t);
  return (t) => {
    let s = ruido();
    // búsqueda del ronquido activo
    let lo = 0, hi = inicios.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (inicios[m] <= t) lo = m; else hi = m - 1; }
    if (inicios[lo] <= t) s += ronquido(t - inicios[lo], dur, amp);
    return s;
  };
}

test('habitación en silencio: no detecta nada', () => {
  const { onset } = correr(fondo(rng(3)), 300);
  assert.equal(onset, null);
});

test('detecta el inicio del ronquido (empieza a los 120 s)', () => {
  const { onset } = correr(escenaRonquidos({ desde: 120 }), 240);
  assert.ok(onset !== null, 'debería detectar');
  assert.ok(Math.abs(onset - 120) < 1.5, `onset ${onset}`);
});

test('ronquido suave se detecta con sensibilidad alta', () => {
  const { onset } = correr(escenaRonquidos({ desde: 60, amp: 0.012, seed: 5 }), 180, 'alta');
  assert.ok(onset !== null && Math.abs(onset - 60) < 1.5, `onset ${onset}`);
});

test('ronquido con ritmo lento (cada 7 s) también', () => {
  const { onset } = correr(escenaRonquidos({ desde: 90, periodo: 7, jitter: 1, seed: 9 }), 240);
  assert.ok(onset !== null && Math.abs(onset - 90) < 1.5, `onset ${onset}`);
});

test('habla (ráfagas agudas e irregulares): no detecta', () => {
  const rand = rng(11), ruido = fondo(rng(12));
  // "sílabas": ruido de banda ancha con formantes altos, en ráfagas irregulares
  const hp = biquad('hp', 1200);
  const bursts = [];
  for (let t = 5; t < 300; t += 0.3 + rand() * 1.5) bursts.push([t, 0.15 + rand() * 0.4]);
  let k = 0;
  const s = (t) => {
    while (k < bursts.length - 1 && bursts[k + 1][0] <= t) k++;
    const [b, d] = bursts[k];
    const on = t >= b && t < b + d;
    return ruido() + (on ? hp((rand() * 2 - 1) * 0.08) : hp(0));
  };
  assert.equal(correr(s, 300).onset, null);
});

test('golpes sueltos irregulares (puerta, movimientos): no detecta', () => {
  const ruido = fondo(rng(21));
  const golpes = [12, 50, 53, 131, 200, 207, 260];
  const s = (t) => {
    let x = ruido();
    for (const g of golpes) if (t >= g && t < g + 0.4) x += Math.sin(2 * Math.PI * 80 * (t - g)) * Math.exp(-(t - g) * 8) * 0.2;
    return x;
  };
  assert.equal(correr(s, 300).onset, null);
});

test('ventilador que se enciende (ruido continuo grave): no detecta', () => {
  const r = rng(31), lp = biquad('lp', 400), ruido = fondo(rng(32));
  const s = (t) => ruido() + (t > 60 ? lp((r() * 2 - 1) * 0.1) : lp(0));
  assert.equal(correr(s, 300).onset, null);
});

test('ronquido con un ventilador de fondo: detecta', () => {
  const r = rng(41), lpf = biquad('lp', 400);
  const ron = escenaRonquidos({ desde: 100, amp: 0.08, seed: 42 });
  const s = (t) => ron(t) + lpf((r() * 2 - 1) * 0.05);
  const { onset } = correr(s, 220);
  assert.ok(onset !== null && Math.abs(onset - 100) < 2, `onset ${onset}`);
});
