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

// ---- Tos ----
// Tos: golpe explosivo (ataque casi instantáneo), corto, de banda ancha con algo de graves.
function tosEn(rand) {
  const hp = biquad('hp', 300);
  return (t, dur = 0.35, amp = 0.12) => {
    if (t < 0 || t > dur) return 0;
    const env = Math.min(1, t / 0.008) * Math.exp(-t / (dur * 0.35));
    const ruido = rand() * 2 - 1;
    const grave = Math.sin(2 * Math.PI * 150 * t) * 0.6;
    return (hp(ruido) * 0.8 + grave * 0.5 + ruido * 0.3) * env * amp;
  };
}
function escenaTos({ golpes, seed = 51, amp = 0.12, dur = 0.35, extra = () => 0 }) {
  const rand = rng(seed), ruido = fondo(rng(seed + 1)), tos = tosEn(rng(seed + 2));
  golpes.sort((a, b) => a - b);
  let k = 0;
  return (t) => {
    while (k < golpes.length - 1 && golpes[k + 1] <= t) k++;
    return ruido() + extra(t) + (golpes[k] <= t ? tos(t - golpes[k], dur, amp) : 0);
  };
}

test('tos suelta y regular (cada 4 s): no detecta', () => {
  const golpes = []; for (let t = 30; t < 200; t += 4 + ((t * 7) % 1) * 0.6 - 0.3) golpes.push(t);
  assert.equal(correr(escenaTos({ golpes }), 220).onset, null);
});

test('ataques de tos (2-3 golpes seguidos, cada 5 s): no detecta', () => {
  const golpes = []; for (let t = 30; t < 200; t += 5) { golpes.push(t, t + 0.55); if (Math.round(t) % 10 === 0) golpes.push(t + 1.1); }
  assert.equal(correr(escenaTos({ golpes, seed: 61 }), 220).onset, null);
  assert.equal(correr(escenaTos({ golpes, seed: 62 }), 220, 'alta').onset, null);
});

test('tos larga y fuerte (0,6 s) cada 4 s: no detecta', () => {
  const golpes = []; for (let t = 20; t < 200; t += 4) golpes.push(t);
  assert.equal(correr(escenaTos({ golpes, dur: 0.6, amp: 0.2, seed: 71 }), 220).onset, null);
});

test('tose un rato y luego ronca: detecta el ronquido, no la tos', () => {
  const ron = escenaRonquidos({ desde: 150, seed: 81 });
  const golpes = []; for (let t = 40; t < 120; t += 3.5) golpes.push(t, t + 0.5);
  const { onset } = correr(escenaTos({ golpes, seed: 82, extra: (t) => ron(t) }), 260);
  assert.ok(onset !== null && Math.abs(onset - 150) < 1.5, `onset ${onset}`);
});

// Tos "de pecho": mucha energía grave (el caso que se confundía en el teléfono)
function escenaTosGrave({ golpes, seed = 91, dur = 0.45, amp = 0.15, extra = () => 0 }) {
  const ruido = fondo(rng(seed)), r = rng(seed + 1), lp = biquad('lp', 600);
  golpes.sort((a, b) => a - b);
  let k = 0;
  return (t) => {
    while (k < golpes.length - 1 && golpes[k + 1] <= t) k++;
    const u = t - golpes[k];
    let x = 0;
    if (u >= 0 && u < dur) {
      const env = Math.min(1, u / 0.01) * Math.exp(-u / (dur * 0.4));
      x = (lp(r() * 2 - 1) * 1.5 + Math.sin(2 * Math.PI * 120 * u) * 0.5 + (r() * 2 - 1) * 0.15) * env * amp;
    } else lp(0);
    return ruido() + extra(t) + x;
  };
}

test('tos de pecho (grave) cada 4 s: no detecta', () => {
  const golpes = []; for (let t = 30; t < 200; t += 4 + ((t * 3) % 1) * 0.8 - 0.4) golpes.push(t);
  assert.equal(correr(escenaTosGrave({ golpes }), 220).onset, null);
  assert.equal(correr(escenaTosGrave({ golpes, seed: 92 }), 220, 'alta').onset, null);
});

test('ataques de tos de pecho (dobles) cada 5 s: no detecta', () => {
  const golpes = []; for (let t = 30; t < 200; t += 5) golpes.push(t, t + 0.6);
  assert.equal(correr(escenaTosGrave({ golpes, seed: 93 }), 220).onset, null);
});

test('tos de pecho y luego ronquido: detecta el ronquido', () => {
  const ron = escenaRonquidos({ desde: 150, seed: 94 });
  const golpes = []; for (let t = 40; t < 125; t += 4) golpes.push(t);
  const { onset } = correr(escenaTosGrave({ golpes, seed: 95, extra: (t) => ron(t) }), 260);
  assert.ok(onset !== null && Math.abs(onset - 150) < 1.5, `onset ${onset}`);
});

test('ronquido áspero (arranque rápido y amplitud irregular) se sigue detectando', () => {
  const rand = rng(101), ruido = fondo(rng(102)), lp = biquad('lp', 500);
  const inicios = []; for (let t = 80; t < 400; t += 3.5 + rand() * 1.5) inicios.push(t);
  let k = 0, am = 1;
  const s = (t) => {
    while (k < inicios.length - 1 && inicios[k + 1] <= t) k++;
    const u = t - inicios[k], dur = 0.9;
    let x = ruido();
    if (u >= 0 && u < dur) {
      if (Math.random() < 20 / SR) am = 0.6 + rand() * 0.8; // aleteo irregular del paladar
      const env = Math.min(1, u / 0.18) * (1 - (u / dur) ** 4);
      x += (lp(rand() * 2 - 1) * 2 + Math.sin(2 * Math.PI * 70 * u) * 0.6) * env * am * 0.06;
    }
    return x;
  };
  const { onset } = correr(s, 200);
  assert.ok(onset !== null && Math.abs(onset - 80) < 1.5, `onset ${onset}`);
});
