// Lluvia generada en el propio teléfono (no hace falta internet ni archivos)
// y codificación WAV de la grabación.

// Genera 30 s de lluvia estéreo que se repiten sin corte.
export function crearBufferLluvia(ctx, segundos = 30) {
  const sr = ctx.sampleRate;
  const fundido = 2;
  const total = Math.floor(sr * (segundos + fundido));
  const n = Math.floor(sr * segundos);
  const f = Math.floor(sr * fundido);
  const buf = ctx.createBuffer(2, n, sr);
  for (let c = 0; c < 2; c++) {
    const x = new Float32Array(total);
    // Ruido rosa (Paul Kellet) = el "shhh" de la lluvia
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    // Ruido marrón = el rumor grave
    let br = 0;
    // Gotas: ráfagas cortas que decaen
    let gota = 0, gotaAmp = 0, hp = 0, prev = 0;
    for (let i = 0; i < total; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;    b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;    b5 = -0.7616 * b5 - w * 0.016898;
      const rosa = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
      br = (br + 0.02 * w) / 1.02;
      if (Math.random() < 28 / sr) { gotaAmp = 0.15 + Math.random() * 0.35; gota = 1; }
      gota *= 0.9985;
      // pasa-altos simple para que las gotas suenen "finas"
      const g = w * gota * gotaAmp;
      hp = 0.85 * (hp + g - prev); prev = g;
      x[i] = rosa * 0.55 + br * 2.2 + hp * 0.5;
    }
    // Fundido del final sobre el principio para que el bucle no se note
    const d = buf.getChannelData(c);
    for (let i = 0; i < n; i++) d[i] = x[i];
    for (let i = 0; i < f; i++) {
      const a = i / f;
      d[i] = x[i] * a + x[n + i] * (1 - a);
    }
    // Normalizar
    let pico = 0;
    for (let i = 0; i < n; i++) pico = Math.max(pico, Math.abs(d[i]));
    const k = 0.8 / (pico || 1);
    for (let i = 0; i < n; i++) d[i] *= k;
  }
  return buf;
}

export class Lluvia {
  constructor(ctx) { this.ctx = ctx; this.buf = null; this.src = null; this.gain = null; this.vol = 0.5; }
  iniciar(vol = this.vol, fundidoSeg = 8) {
    if (this.src) return;
    if (!this.buf) this.buf = crearBufferLluvia(this.ctx);
    this.vol = vol;
    const g = this.ctx.createGain();
    const t = this.ctx.currentTime;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0001, curva(vol)), t + fundidoSeg);
    const s = this.ctx.createBufferSource();
    s.buffer = this.buf; s.loop = true;
    s.connect(g).connect(this.ctx.destination);
    s.start();
    this.src = s; this.gain = g;
  }
  volumen(v) {
    this.vol = v;
    if (this.gain) this.gain.gain.setTargetAtTime(Math.max(0.0001, curva(v)), this.ctx.currentTime, 0.1);
  }
  detener() {
    if (!this.src) return;
    const s = this.src, g = this.gain, t = this.ctx.currentTime;
    g.gain.cancelScheduledValues(t);
    g.gain.setValueAtTime(g.gain.value, t);
    g.gain.linearRampToValueAtTime(0, t + 0.6);
    s.stop(t + 0.7);
    this.src = null; this.gain = null;
  }
  get sonando() { return !!this.src; }
}
const curva = (v) => v * v; // el oído percibe mejor una curva cuadrática

export function wav(int16, rate) {
  const len = int16.length * 2;
  const b = new ArrayBuffer(44 + len);
  const v = new DataView(b);
  const s = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  s(0, 'RIFF'); v.setUint32(4, 36 + len, true); s(8, 'WAVE');
  s(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  s(36, 'data'); v.setUint32(40, len, true);
  new Int16Array(b, 44).set(int16);
  return new Blob([b], { type: 'audio/wav' });
}
