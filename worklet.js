// AudioWorklet: recibe 2 canales (0 = micrófono tal cual, 1 = micrófono filtrado 70-900 Hz).
// Cada 50 ms calcula energía y proporción en la banda del ronquido, y baja el audio a ~16 kHz
// en Int16 para guardarlo. Envía lotes al hilo principal cada ~250 ms.
class Escucha extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frameLen = Math.round(sampleRate * 0.05);
    this.factor = Math.max(1, Math.round(sampleRate / 16000));
    this.eRaw = 0; this.eFil = 0; this.n = 0;
    this.acc = 0; this.accN = 0;
    this.pcm = new Int16Array(Math.ceil(sampleRate / this.factor) + 16);
    this.pcmN = 0;
    this.frames = [];
    this.activo = true;
    this.port.onmessage = (e) => { if (e.data === 'stop') this.activo = false; };
  }
  process(inputs) {
    if (!this.activo) return false;
    const inp = inputs[0];
    if (!inp || !inp[0]) return true;
    const raw = inp[0];
    const fil = inp[1] || inp[0];
    for (let i = 0; i < raw.length; i++) {
      const r = raw[i], f = fil[i];
      this.eRaw += r * r; this.eFil += f * f; this.n++;
      this.acc += r; this.accN++;
      if (this.accN === this.factor) {
        let s = this.acc / this.factor;
        s = s < -1 ? -1 : s > 1 ? 1 : s;
        this.pcm[this.pcmN++] = s * 32767;
        this.acc = 0; this.accN = 0;
      }
      if (this.n === this.frameLen) {
        const db = 10 * Math.log10(this.eFil / this.n + 1e-12);
        const ratio = this.eFil / (this.eRaw + 1e-12);
        this.frames.push(db, ratio);
        this.eRaw = 0; this.eFil = 0; this.n = 0;
        if (this.frames.length >= 10) this.#enviar();
      }
    }
    return true;
  }
  #enviar() {
    const pcm = this.pcm.slice(0, this.pcmN);
    this.port.postMessage({ pcm, frames: this.frames, rate: sampleRate / this.factor }, [pcm.buffer]);
    this.pcmN = 0;
    this.frames = [];
  }
}
registerProcessor('escucha', Escucha);
