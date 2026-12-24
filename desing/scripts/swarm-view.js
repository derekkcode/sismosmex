/*
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
 * █                                                        █
 * █  les gustan mis endpoints?... o porque los ven tanto,  █    ▄██▄██▄
 * █  bastaa me chiveo mil jeje uwu #descubierto #chasepa   █    ▀█████▀
 * █                                                     ▼  █      ▀█▀
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 */
/**
 * Gráficas del visor Swarm: señal sísmica filtrada (1 - 10 Hz) y STA/LTA de la estación abierta.
 * Ambas muestran la misma ventana de tiempo sin importar cuántas muestras por segundo envía la estación.
 */

import { getLocale, t } from './i18n.js';
import { UI_FONT } from './display-settings.js';

export const SWARM_WINDOW_SEC = 60;
// Segundos previos a la ventana visible, para que el filtro ya esté asentado al empezar a dibujar
const FILTER_MARGIN_SEC = 5;

// Por debajo de esto solo hay ruido numérico: no se amplía más
const MIN_SCALE_GAL = 0.00001;
const MIN_TOP_RATIO = 6;

// La P lleva el mismo color que en el mapa
export const PHASE_COLORS = { P: '#80d8ff', S: '#ff5a4d' };

const COLORS = { background: '#12151a', grid: '#1d2a41', baseline: '#31476d', text: '#9fb2d4', wave: '#7ddc5c', ratio: '#ffe600', threshold: '#ff5a4d' };

export const clockTime = (ms) => new Date(ms).toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });

/** Filtro pasa-banda 1 - 10 Hz. Se reinicia en cada hueco para no dibujar un salto que no existió */
export function bandpass(times, values, sampleRate, gapMs) {
  const dt = 1 / sampleRate;
  const tauHigh = 1 / (2 * Math.PI);
  const alphaHigh = tauHigh / (tauHigh + dt);
  const tauLow = 1 / (2 * Math.PI * Math.min(10, sampleRate * 0.46));
  const alphaLow = dt / (tauLow + dt);

  let high = 0;
  let low = 0;
  return values.map((value, i) => {
    if (i === 0 || times[i] - times[i - 1] > gapMs) {
      high = 0;
      low = 0;
    } else {
      high = alphaHigh * (high + value - values[i - 1]);
      low += alphaLow * (high - low);
    }
    return low;
  });
}

/** Señal reciente del sensor que se muestra */
export class SwarmTrace {
  constructor() {
    this.clear();
  }

  clear() {
    this.channel = null;
    this.sampleRate = 0;
    this.thresholdRatio = 0;
    this.times = [];
    this.accelGal = [];
    this.staLta = [];
    this.filtered = [];
    this.peakGal = 0;
  }

  get isEmpty() {
    return this.times.length < 2;
  }

  get endMs() {
    return this.times.at(-1) ?? 0;
  }

  get startMs() {
    return this.endMs - SWARM_WINDOW_SEC * 1000;
  }

  /** Posición horizontal de una hora en una gráfica de ancho `w` */
  xOf(timeMs, w) {
    return ((timeMs - this.startMs) / (SWARM_WINDOW_SEC * 1000)) * w;
  }

  /** Separación a partir de la cual dos muestras seguidas son un hueco en la señal */
  get gapMs() {
    return 2500 / this.sampleRate;
  }

  load(channel, segments) {
    this.clear();
    this.channel = channel;
    for (const segment of segments) this.push(segment);
    this.refresh();
  }

  append(segment) {
    this.push(segment);
    this.refresh();
  }

  push({ startMs, sampleRate, accelGal, staLta, thresholdRatio }) {
    this.sampleRate = sampleRate;
    this.thresholdRatio = thresholdRatio;
    const lastMs = this.endMs;
    for (let i = 0; i < accelGal.length; i++) {
      const time = startMs + (i * 1000) / sampleRate;
      if (time <= lastMs) continue;
      this.times.push(time);
      this.accelGal.push(accelGal[i]);
      this.staLta.push(staLta[i]);
    }
  }

  refresh() {
    const oldestMs = this.startMs - FILTER_MARGIN_SEC * 1000;
    const expired = Math.max(0, this.times.findIndex((time) => time >= oldestMs));
    for (const list of [this.times, this.accelGal, this.staLta]) list.splice(0, expired);

    this.filtered = bandpass(this.times, this.accelGal, this.sampleRate, this.gapMs);
    this.peakGal = this.filtered.reduce((peak, value, i) => (this.times[i] >= this.startMs ? Math.max(peak, Math.abs(value)) : peak), 0);
  }
}

/** Ajusta el lienzo a los píxeles reales de la pantalla para que no se vea borroso */
function prepareCanvas(canvas) {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return null;
  const pixelRatio = (window.devicePixelRatio || 1) * (canvas.getBoundingClientRect().width / w);
  const width = Math.round(w * pixelRatio);
  const height = Math.round(h * pixelRatio);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(width / w, 0, 0, height / h, 0, 0);
  ctx.fillStyle = COLORS.background;
  ctx.fillRect(0, 0, w, h);
  // El texto de las gráficas sigue el tamaño elegido en Ajustes (1rem = 10 px)
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 10;
  const setFont = (size, weight = 400) => { ctx.font = `${weight} ${size * rem}px ${UI_FONT}`; };
  return { ctx, w, h, rem, setFont };
}

function strokeLine(ctx, x1, y1, x2, y2) {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

/** Traza una serie. Si hay varias muestras por columna dibuja su mínimo y máximo, para no perder ningún pico */
function strokeSeries(ctx, trace, values, w, yOf) {
  const { times, startMs, gapMs } = trace;
  const msToX = w / (SWARM_WINDOW_SEC * 1000);
  let column = null;
  let low = 0;
  let high = 0;
  const drawColumn = () => {
    if (column === null) return;
    ctx.lineTo(column, yOf(low));
    ctx.lineTo(column, yOf(high));
  };

  ctx.lineWidth = 1.35;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (let i = 0; i < times.length; i++) {
    if (times[i] < startMs) continue;
    const x = Math.round((times[i] - startMs) * msToX * 2) / 2;
    const isGap = column === null || times[i] - times[i - 1] > gapMs;
    if (isGap || x !== column) {
      drawColumn();
      if (isGap) ctx.moveTo(x, yOf(values[i]));
      column = x;
      low = values[i];
      high = values[i];
    } else {
      low = Math.min(low, values[i]);
      high = Math.max(high, values[i]);
    }
  }
  drawColumn();
  ctx.stroke();
}

function drawTimeGrid({ ctx, w, h, rem, setFont }, trace, withLabels) {
  const stepMs = 10000;
  // En una gráfica angosta la hora va cada 20 segundos
  const labelStepMs = trace.xOf(trace.startMs + stepMs, w) < 5.5 * rem ? 2 * stepMs : stepMs;
  ctx.strokeStyle = COLORS.grid;
  ctx.lineWidth = 1;
  ctx.fillStyle = COLORS.text;
  ctx.textAlign = 'center';
  setFont(1);
  for (let time = Math.ceil(trace.startMs / stepMs) * stepMs; time < trace.endMs; time += stepMs) {
    const x = trace.xOf(time, w);
    strokeLine(ctx, x, 0, x, h);
    // Los bordes quedan libres para la escala y para que la hora no se corte
    if (withLabels && time % labelStepMs === 0 && x > 10 * rem && x < w - 2.5 * rem) ctx.fillText(clockTime(time), x, h - 6);
  }
}

/** Llegada de las ondas P y S: línea continua si la estación la detectó, punteada si es calculada */
function drawPhases({ ctx, w, h, rem, setFont }, trace, phases, withTags) {
  for (const { name, timeMs, detected } of phases) {
    if (timeMs < trace.startMs || timeMs > trace.endMs) continue;
    const x = trace.xOf(timeMs, w);
    ctx.strokeStyle = PHASE_COLORS[name];
    ctx.lineWidth = 2;
    ctx.setLineDash(detected ? [] : [6, 4]);
    // Con rótulo, la línea no cruza los textos de arriba ni las horas de abajo
    const top = 2.2 * rem;
    strokeLine(ctx, x, withTags ? top : 0, x, withTags ? h - 1.8 * rem : h);
    ctx.setLineDash([]);
    if (!withTags) continue;

    const size = 1.8 * rem;
    const left = Math.min(Math.max(0, x - size / 2), w - size);
    ctx.fillStyle = PHASE_COLORS[name];
    ctx.beginPath();
    ctx.roundRect(left, top, size, size, 5);
    ctx.fill();
    ctx.fillStyle = COLORS.background;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    setFont(1.3, 700);
    ctx.fillText(name, left + size / 2, top + size / 2 + 1);
    ctx.textBaseline = 'alphabetic';
  }
}

export class SwarmView {
  constructor(waveCanvas, staltaCanvas) {
    this.waveCanvas = waveCanvas;
    this.staltaCanvas = staltaCanvas;
    this.trace = new SwarmTrace();
    this.scaleGal = null;
  }

  clear() {
    this.trace.clear();
    this.scaleGal = null;
  }

  draw(waitingText, phases = []) {
    this.drawWave(waitingText, phases);
    this.drawStaLta(phases);
  }

  drawWave(waitingText, phases) {
    const view = prepareCanvas(this.waveCanvas);
    if (!view) return;
    const { ctx, w, h, rem, setFont } = view;
    const { trace } = this;

    if (!trace.isEmpty) drawTimeGrid(view, trace, true);
    ctx.strokeStyle = COLORS.baseline;
    ctx.lineWidth = 1;
    strokeLine(ctx, 0, h / 2, w, h / 2);

    if (trace.isEmpty) {
      ctx.fillStyle = COLORS.text;
      ctx.textAlign = 'center';
      setFont(1.3);
      ctx.fillText(waitingText, w / 2, h / 2 - 8, w - 20);
      return;
    }

    // La escala sube rápido para no recortar una onda y baja despacio al volver la calma
    const target = Math.max(MIN_SCALE_GAL, trace.peakGal);
    const speed = target > this.scaleGal ? 0.12 : 0.015;
    this.scaleGal = this.scaleGal === null ? target : this.scaleGal + (target - this.scaleGal) * speed;

    ctx.strokeStyle = COLORS.wave;
    strokeSeries(ctx, trace, trace.filtered, w, (value) => h / 2 - (value / this.scaleGal) * h * 0.36);
    drawPhases(view, trace, phases, true);

    const scaleText = Number(this.scaleGal.toPrecision(2));
    ctx.fillStyle = COLORS.text;
    ctx.textAlign = 'left';
    setFont(1.1);
    ctx.fillText(`+${scaleText} gal`, 8, 1.5 * rem);
    ctx.fillText(`-${scaleText} gal`, 8, h - 6);
    const freeWidth = w - ctx.measureText(`+${scaleText} gal`).width - 26;
    ctx.textAlign = 'right';
    ctx.fillText(t('seedlink.liveFooter', { n: SWARM_WINDOW_SEC }), w - 8, 1.5 * rem, freeWidth);
  }

  drawStaLta(phases) {
    const view = prepareCanvas(this.staltaCanvas);
    if (!view || this.trace.isEmpty) return;
    const { ctx, w, h, rem, setFont } = view;
    const { trace } = this;
    const top = Math.max(MIN_TOP_RATIO, trace.thresholdRatio * 1.5);
    const yOf = (ratio) => h - 2 - (Math.min(top, ratio) / top) * (h - 4);

    drawTimeGrid(view, trace, false);
    const thresholdY = yOf(trace.thresholdRatio);
    ctx.strokeStyle = COLORS.threshold;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    strokeLine(ctx, 0, thresholdY, w, thresholdY);
    ctx.setLineDash([]);

    ctx.strokeStyle = COLORS.ratio;
    strokeSeries(ctx, trace, trace.staLta, w, yOf);
    drawPhases(view, trace, phases, false);

    ctx.fillStyle = COLORS.text;
    ctx.textAlign = 'left';
    setFont(1.1);
    ctx.fillText(t('seedlink.threshold', { n: trace.thresholdRatio.toFixed(1) }), 8, Math.max(1.3 * rem, thresholdY - 5));
  }
}
