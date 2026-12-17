import { SnoreDetector } from './detector.js';
import { Lluvia, wav } from './sonido.js';

const $ = (id) => document.getElementById(id);
const DURACION_GRAB = +new URLSearchParams(location.search).get('grab') || 600; // 10 minutos (?grab=N solo para pruebas)
const PREVIO = 3;               // segundos antes del primer ronquido que también se guardan
const ANILLO = 120;             // segundos de audio que se mantienen en memoria mientras escucha
const HINTS = {
  baja: 'Si hay ruido en la habitación o duermes acompañado.',
  media: 'Para una habitación normal.',
  alta: 'Si roncas suave o el teléfono queda lejos de la cama.',
};

// ---------- Preferencias (solo comodidad) ----------
const pref = (() => { try { return JSON.parse(localStorage.getItem('roncar') || '{}'); } catch { return {}; } })();
const guardarPref = () => { try { localStorage.setItem('roncar', JSON.stringify(pref)); } catch {} };
let sens = pref.sens || 'media';
let vol = pref.vol ?? 45;

// ---------- Estado ----------
let ctx = null, lluvia = null, worklet = null, wlListo = false;
let stream = null, nodos = [], wakeLock = null;
let fase = 'inicio';
let det = null, rate = 16000, anillo = null, total = 0, frameN = 0;
let grab = null, grabN = 0;
let activadaEn = 0, ronquidoEn = null, ultimoDb = -100;
let relojTimer = 0, dimTimer = 0;

function mostrar(id) {
  document.querySelectorAll('.scr').forEach((s) => s.classList.toggle('on', s.id === id));
  document.body.classList.toggle('nocturno', id === 'noche');
  document.querySelector('meta[name=theme-color]').content = id === 'noche' ? '#07090E' : '#1E2536';
  window.scrollTo(0, 0);
}
function aviso(t) {
  const a = $('aviso'); a.textContent = t; a.classList.add('on');
  clearTimeout(aviso.t); aviso.t = setTimeout(() => a.classList.remove('on'), 3200);
}
const hora = (ms) => new Date(ms).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', hour12: false });
function duracion(seg) {
  seg = Math.max(0, Math.round(seg));
  if (seg < 60) return `${seg} s`;
  const h = Math.floor(seg / 3600), m = Math.floor((seg % 3600) / 60);
  return h ? `${h} h ${m} min` : `${m} min`;
}
const mmss = (s) => { s = Math.max(0, Math.floor(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

function getCtx() {
  if (!ctx) {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    lluvia = new Lluvia(ctx);
  }
  return ctx;
}

// ---------- Inicio ----------
function pintarSens() {
  document.querySelectorAll('#sens button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === sens)));
  $('sensHint').textContent = HINTS[sens];
}
function pintarVol() { $('vol').value = vol; $('vol').style.setProperty('--p', `${(vol - 5) / 95 * 100}%`); }
$('sens').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  sens = b.dataset.v; pref.sens = sens; guardarPref(); pintarSens();
});
$('vol').addEventListener('input', () => {
  vol = +$('vol').value; pref.vol = vol; guardarPref(); pintarVol();
  if (lluvia) lluvia.volumen(vol / 100);
});
$('probar').addEventListener('click', async () => {
  const c = getCtx(); await c.resume();
  if (lluvia.sonando) { lluvia.detener(); $('probar').setAttribute('aria-pressed', 'false'); $('probar').textContent = 'Probar'; }
  else { lluvia.iniciar(vol / 100, 1.5); $('probar').setAttribute('aria-pressed', 'true'); $('probar').textContent = 'Parar'; }
});

$('empezar').addEventListener('click', empezar);
$('volver').addEventListener('click', () => mostrar('inicio'));

async function empezar() {
  const c = getCtx();
  try { await c.resume(); } catch {}
  if (lluvia.sonando) { lluvia.detener(); $('probar').setAttribute('aria-pressed', 'false'); $('probar').textContent = 'Probar'; }
  $('empezar').disabled = true;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    });
  } catch (e) {
    $('empezar').disabled = false;
    mostrar('sinmic');
    return;
  }
  try {
    if (!wlListo) {
      if (!window.WORKLET_SRC) await c.audioWorklet.addModule('worklet.js');
      else {
        // Versión de un solo archivo: el worklet va incrustado
        const src = window.WORKLET_SRC;
        try { await c.audioWorklet.addModule('data:text/javascript;charset=utf-8,' + encodeURIComponent(src)); }
        catch { await c.audioWorklet.addModule(URL.createObjectURL(new Blob([src], { type: 'text/javascript' }))); }
      }
      wlListo = true;
    }
  } catch (e) {
    $('empezar').disabled = false;
    stream.getTracks().forEach((t) => t.stop());
    aviso('Este navegador no permite analizar audio. Usa Chrome actualizado.');
    return;
  }
  // Grafo: micrófono -> [canal 0: tal cual] + [canal 1: filtrado 70-900 Hz] -> worklet
  const src = c.createMediaStreamSource(stream);
  const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 70;
  const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 900;
  const mg = c.createChannelMerger(2);
  src.connect(mg, 0, 0);
  src.connect(hp); hp.connect(lp); lp.connect(mg, 0, 1);
  worklet = new AudioWorkletNode(c, 'escucha', {
    numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
    channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'discrete',
  });
  const mudo = c.createGain(); mudo.gain.value = 0;
  mg.connect(worklet); worklet.connect(mudo); mudo.connect(c.destination);
  nodos = [src, hp, lp, mg, worklet, mudo];
  worklet.port.onmessage = (e) => lote(e.data);

  det = new SnoreDetector({ sensibilidad: sens });
  anillo = null; total = 0; frameN = 0; grab = null; grabN = 0;
  activadaEn = Date.now(); ronquidoEn = null;
  await borrarNoche();
  fase = 'escuchando';
  $('empezar').disabled = false;
  await pedirWakeLock();
  mostrar('noche');
  pintarNoche();
  clearInterval(relojTimer); relojTimer = setInterval(pintarNoche, 1000);
  despertarPantalla();
}

// ---------- Procesado de audio ----------
function lote({ pcm, frames, rate: r }) {
  if (!anillo) { rate = Math.round(r); anillo = new Int16Array(rate * ANILLO); }
  // 1) guardar audio en el anillo (y en la grabación si ya empezó)
  for (let i = 0; i < pcm.length; i++) anillo[(total + i) % anillo.length] = pcm[i];
  total += pcm.length;
  if (fase === 'grabando') {
    const n = Math.min(pcm.length, grab.length - grabN);
    grab.set(pcm.subarray(0, n), grabN); grabN += n;
    if (grabN >= grab.length) { finGrabacion(); return; }
  }
  // 2) detección
  if (fase !== 'escuchando') return;
  for (let i = 0; i < frames.length; i += 2) {
    const t = frameN++ * 0.05;
    ultimoDb = frames[i];
    const r2 = det.push(frames[i], frames[i + 1], t);
    if (r2 && r2.onset != null) { empiezaRonquido(r2.onset); break; }
  }
}

function empiezaRonquido(onsetSeg) {
  ronquidoEn = activadaEn + onsetSeg * 1000;
  // Copiamos del anillo desde unos segundos antes del primer ronquido
  let desde = Math.max(0, Math.round((onsetSeg - PREVIO) * rate));
  desde = Math.max(desde, total - anillo.length);
  grab = new Int16Array(DURACION_GRAB * rate);
  grabN = 0;
  for (let s = desde; s < total && grabN < grab.length; s++) grab[grabN++] = anillo[s % anillo.length];
  fase = 'grabando';
  pintarNoche();
  if (grabN >= grab.length) finGrabacion();
}

async function finGrabacion() {
  pararMicro();
  fase = 'lluvia';
  getCtx();
  lluvia.iniciar(vol / 100, 20);
  if ('mediaSession' in navigator) {
    try { navigator.mediaSession.metadata = new MediaMetadata({ title: 'Lluvia', artist: 'Ronqui' }); } catch {}
  }
  pintarNoche();
  await guardarNoche({ terminada: false });
}

function pararMicro() {
  if (worklet) { try { worklet.port.postMessage('stop'); } catch {} }
  nodos.forEach((n) => { try { n.disconnect(); } catch {} });
  nodos = []; worklet = null;
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
}

// ---------- Pantalla de noche ----------
function pintarNoche() {
  if (fase === 'inicio') return;
  const ahora = Date.now();
  $('reloj').textContent = hora(ahora);
  const est = $('estado'), det_ = $('detalle'), med = $('medidor');
  est.classList.toggle('rec', fase === 'grabando');
  if (fase === 'escuchando') {
    est.innerHTML = '<span class="punto"></span>Escuchando';
    det_.textContent = `Activada hace ${duracion((ahora - activadaEn) / 1000)}`;
    med.style.visibility = 'visible';
    const f = det.fondo ?? -60;
    const pct = (x) => Math.max(0, Math.min(1, (x - (f - 10)) / 40)) * 100;
    med.querySelector('i').style.width = `${pct(ultimoDb)}%`;
    med.querySelector('b').style.left = `${pct(f + det.umbralDb)}%`;
  } else if (fase === 'grabando') {
    est.innerHTML = '<span class="punto"></span>Grabando';
    det_.textContent = `Empezaste a roncar a las ${hora(ronquidoEn)} · quedan ${mmss(DURACION_GRAB - grabN / rate)}`;
    med.style.visibility = 'hidden';
  } else if (fase === 'lluvia') {
    est.innerHTML = '<span class="punto"></span>Lluvia';
    det_.textContent = `Empezaste a roncar a las ${hora(ronquidoEn)}`;
    med.style.visibility = 'hidden';
  }
}
function despertarPantalla() {
  $('noche').classList.remove('dim');
  clearTimeout(dimTimer);
  dimTimer = setTimeout(() => $('noche').classList.add('dim'), 15000);
}
$('noche').addEventListener('pointerdown', despertarPantalla);

async function pedirWakeLock() {
  try {
    if ('wakeLock' in navigator) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    }
  } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && fase !== 'inicio' && !wakeLock) pedirWakeLock();
  if (document.visibilityState === 'visible' && ctx && ctx.state !== 'running' && fase !== 'inicio') ctx.resume().catch(() => {});
});

// Mantener pulsado para terminar (evita apagarlo dormido sin querer)
(() => {
  const b = $('terminar'), barra = b.querySelector('i');
  let t0 = 0, raf = 0;
  const MS = 1400;
  const paso = () => {
    const p = Math.min(1, (performance.now() - t0) / MS);
    barra.style.width = `${p * 100}%`;
    if (p >= 1) { soltar(); terminar(); return; }
    raf = requestAnimationFrame(paso);
  };
  const soltar = () => { cancelAnimationFrame(raf); t0 = 0; barra.style.width = '0'; };
  b.addEventListener('pointerdown', (e) => { e.preventDefault(); t0 = performance.now(); raf = requestAnimationFrame(paso); });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => b.addEventListener(ev, soltar));
  b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') terminar(); });
  b.addEventListener('contextmenu', (e) => e.preventDefault());
})();

async function terminar() {
  const estaba = fase;
  pararMicro();
  if (lluvia) lluvia.detener();
  clearInterval(relojTimer); clearTimeout(dimTimer);
  if (wakeLock) { try { await wakeLock.release(); } catch {} wakeLock = null; }
  fase = 'inicio';
  if (estaba === 'grabando' && grab) grab = grab.slice(0, grabN);
  const noche = await guardarNoche({ terminada: true });
  mostrarManana(noche);
}

// ---------- Mañana ----------
let urlAudio = null;
function mostrarManana(n) {
  const audio = $('audio');
  audio.pause();
  if (urlAudio) { URL.revokeObjectURL(urlAudio); urlAudio = null; }
  const durNoche = ((n.fin || Date.now()) - n.activadaEn) / 1000;
  if (n.ronquidoEn) {
    $('conRonquido').style.display = '';
    $('sinRonquido').style.display = 'none';
    $('resumen').textContent = `La noche duró ${duracion(durNoche)}.`;
    $('horaRonquido').textContent = hora(n.ronquidoEn);
    $('espera').textContent = duracion((n.ronquidoEn - n.activadaEn) / 1000);
    $('horaInicio').textContent = hora(n.activadaEn);
    urlAudio = URL.createObjectURL(n.audio);
    audio.src = urlAudio;
    nocheActual = n;
  } else {
    $('conRonquido').style.display = 'none';
    $('sinRonquido').style.display = '';
    $('resumen').textContent = '';
    $('sinDetalle').textContent = `Escuché ${duracion(durNoche)} desde las ${hora(n.activadaEn)}. Si roncaste, prueba con sensibilidad más alta.`;
    nocheActual = null;
  }
  $('compartir').style.display = navigator.canShare ? '' : 'none';
  mostrar('manana');
}
let nocheActual = null;

const audio = $('audio');
const pintarPlay = () => {
  $('icoPlay').style.display = audio.paused ? '' : 'none';
  $('icoPausa').style.display = audio.paused ? 'none' : '';
  $('play').setAttribute('aria-label', audio.paused ? 'Reproducir' : 'Pausar');
};
$('play').addEventListener('click', () => { if (audio.paused) audio.play().catch(() => {}); else audio.pause(); });
audio.addEventListener('play', pintarPlay);
audio.addEventListener('pause', pintarPlay);
audio.addEventListener('ended', pintarPlay);
audio.addEventListener('loadedmetadata', () => { $('tTot').textContent = mmss(audio.duration); });
audio.addEventListener('timeupdate', () => {
  if (!audio.duration) return;
  const p = audio.currentTime / audio.duration;
  $('pos').value = Math.round(p * 1000);
  $('pos').style.setProperty('--p', `${p * 100}%`);
  $('tAct').textContent = mmss(audio.currentTime);
});
$('pos').addEventListener('input', () => {
  if (audio.duration) audio.currentTime = (+$('pos').value / 1000) * audio.duration;
});

function nombreArchivo() {
  const d = new Date(nocheActual.ronquidoEn);
  const p = (x) => String(x).padStart(2, '0');
  return `ronquidos-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.wav`;
}
$('descargar').addEventListener('click', () => {
  if (!nocheActual) return;
  const a = document.createElement('a');
  a.href = urlAudio; a.download = nombreArchivo();
  document.body.appendChild(a); a.click(); a.remove();
});
$('compartir').addEventListener('click', async () => {
  if (!nocheActual) return;
  const f = new File([nocheActual.audio], nombreArchivo(), { type: 'audio/wav' });
  if (navigator.canShare && navigator.canShare({ files: [f] })) {
    try { await navigator.share({ files: [f], title: 'Mis ronquidos' }); } catch {}
  } else aviso('Este teléfono no permite compartir el audio. Usa Descargar.');
});
$('nueva').addEventListener('click', async () => {
  audio.pause();
  await borrarNoche();
  nocheActual = null;
  mostrar('inicio');
});

// ---------- Solo la última noche (se sobreescribe), por si Chrome recarga la página ----------
function db() {
  return new Promise((ok, mal) => {
    const r = indexedDB.open('roncar', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('noche');
    r.onsuccess = () => ok(r.result);
    r.onerror = () => mal(r.error);
  });
}
async function idb(modo, fn) {
  try {
    const d = await db();
    return await new Promise((ok, mal) => {
      const tx = d.transaction('noche', modo);
      const req = fn(tx.objectStore('noche'));
      tx.oncomplete = () => ok(req && req.result);
      tx.onerror = () => mal(tx.error);
    });
  } catch { return undefined; }
}
async function guardarNoche({ terminada }) {
  const n = {
    activadaEn, ronquidoEn,
    fin: terminada ? Date.now() : null,
    audio: grab && grabN ? wav(grab.subarray(0, grabN), rate) : null,
  };
  await idb('readwrite', (s) => s.put(n, 'ultima'));
  return n;
}
const borrarNoche = () => idb('readwrite', (s) => s.delete('ultima'));
const leerNoche = () => idb('readonly', (s) => s.get('ultima'));

// ---------- Arranque ----------
pintarSens();
pintarVol();
(async () => {
  const n = await leerNoche();
  if (n && n.activadaEn && (n.ronquidoEn ? n.audio : n.fin)) mostrarManana(n);
})();
if ('serviceWorker' in navigator && location.protocol.startsWith('http') && !window.WORKLET_SRC) navigator.serviceWorker.register('sw.js').catch(() => {});
