// Detector de ronquidos. Lógica pura, sin APIs del navegador, para poder probarla en Node.
//
// Recibe una serie de "frames" de 50 ms con dos medidas:
//   db    -> energía (en dB) de la banda grave, 70-900 Hz, donde vive el ronquido
//   ratio -> qué parte de la energía total cae en esa banda (0..1)
//
// Un ronquido es un "evento" corto (0,25 a 3,5 s) que sobresale del ruido de fondo
// y se repite con el ritmo de la respiración (cada 1,8 a 12 s), de forma bastante regular.
// Cuando encuentra una cadena de N eventos así, devuelve el inicio del primero.

export const SENSIBILIDAD = {
  alta:  { umbralDb: 6,  minEventos: 3 },
  media: { umbralDb: 8,  minEventos: 4 },
  baja:  { umbralDb: 11, minEventos: 5 },
};

export class SnoreDetector {
  constructor({ sensibilidad = 'media', frameSec = 0.05 } = {}) {
    const p = SENSIBILIDAD[sensibilidad] || SENSIBILIDAD.media;
    this.umbralDb = p.umbralDb;
    this.minEventos = p.minEventos;
    this.frameSec = frameSec;
    this.minRatio = 0.45;
    this.minDur = 0.25;
    this.maxDur = 3.5;
    this.huecoMax = 0.2;          // silencio permitido dentro de un mismo evento
    this.intMin = 1.8;            // intervalo mínimo entre ronquidos
    this.intMax = 12;             // intervalo máximo entre ronquidos
    this.maxCV = 0.5;             // irregularidad máxima del ritmo
    this.fondo = null;            // ruido de fondo estimado (dB)
    this.enEvento = false;
    this.inicio = 0;
    this.ultimoArriba = 0;
    this.pico = -Infinity;
    this.eventos = [];
    this.onset = null;
  }

  get umbral() { return (this.fondo ?? -60) + this.umbralDb; }

  // Devuelve { evento, onset } cuando pasa algo, si no null.
  push(db, ratio, t) {
    if (!Number.isFinite(db)) db = -100;
    if (this.fondo === null) this.fondo = db;
    // El fondo baja rápido y sube muy despacio: así un ronquido no lo "arrastra".
    const k = db < this.fondo ? 0.05 : 0.002;
    this.fondo += (db - this.fondo) * k;
    if (this.fondo < -95) this.fondo = -95;

    const arriba = db > this.fondo + this.umbralDb && ratio >= this.minRatio;
    let out = null;

    if (arriba) {
      if (!this.enEvento) { this.enEvento = true; this.inicio = t; this.pico = -Infinity; this.suma = 0; this.n = 0; }
      this.ultimoArriba = t;
      this.suma += db; this.n++;
      if (db - this.fondo > this.pico) this.pico = db - this.fondo;
    } else if (this.enEvento && t - this.ultimoArriba > this.huecoMax) {
      this.enEvento = false;
      const dur = this.ultimoArriba - this.inicio + this.frameSec;
      if (dur >= this.minDur && dur <= this.maxDur) {
        const ev = { inicio: this.inicio, dur, pico: this.pico };
        this.eventos.push(ev);
        out = { evento: ev };
        const onset = this.#buscarCadena();
        if (onset !== null && this.onset === null) { this.onset = onset; out.onset = onset; }
      }
    }
    // Ruido continuo largo (ventilador que arranca, aire acondicionado): no es un ronquido.
    // Lo adoptamos como nuevo ruido de fondo y descartamos el evento.
    if (this.enEvento && t - this.inicio > this.maxDur + 1) {
      this.enEvento = false;
      this.fondo = this.suma / this.n;
    }

    // Guardamos solo los últimos 2 minutos de eventos.
    while (this.eventos.length && t - this.eventos[0].inicio > 120) this.eventos.shift();
    return out;
  }

  #buscarCadena() {
    const ev = this.eventos;
    const cadena = [ev[ev.length - 1]];
    for (let i = ev.length - 2; i >= 0; i--) {
      const d = cadena[0].inicio - ev[i].inicio;
      if (d < this.intMin) continue;      // un evento muy pegado (exhalación, ruido) no rompe la cadena
      if (d > this.intMax) break;
      cadena.unshift(ev[i]);
    }
    if (cadena.length < this.minEventos) return null;
    const ints = [];
    for (let i = 1; i < cadena.length; i++) ints.push(cadena[i].inicio - cadena[i - 1].inicio);
    const media = ints.reduce((a, b) => a + b, 0) / ints.length;
    const sd = Math.sqrt(ints.reduce((a, b) => a + (b - media) ** 2, 0) / ints.length);
    if (sd / media > this.maxCV) return null;
    return cadena[0].inicio;
  }
}
