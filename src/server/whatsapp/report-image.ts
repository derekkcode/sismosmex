/**
 * IMAGEN DEL REPORTE DE UN SISMO: MAPA CON EL EPICENTRO Y TARJETA DE DATOS, CON EL ESTILO DEL MONITOR
 * En las alertas de tsunami el mapa muestra las costas en peligro con los colores del panel de tsunamis.
 */

import fs from 'fs';
import { createRequire } from 'module';
import path from 'path';
import type { SKRSContext2D } from '@napi-rs/canvas';
import { depthColor, magnitudeColor, panelTheme } from '../../../desing/scripts/quake-colors.js';
import { CoastlineFinder } from '../../../desing/scripts/tsunami-coasts.js';
import { greatCircleKm } from '../seedlink/gq-geo';
import type { TsunamiCoast, TsunamiLevel } from '../tsunami/bulletins';
import { MAP_CITIES } from './map-cities';

export interface ReportImageData {
  latitude: number;
  longitude: number;
  magnitude: number;
  depth: number;
  place: string;
  timeText: string;
  title: string;
  intensity: number;
  intensityText: string;
  // Alerta de tsunami: en vez de la intensidad, el peligro en las costas
  tsunami?: { coast: TsunamiCoast; areas: { country: string | null; name: string; level: TsunamiLevel }[] };
}

type Position = [number, number];
type Box = [left: number, top: number, right: number, bottom: number];
interface MapView {
  lat: number;
  lon: number;
  pixelsPerDegree: number;
  height: number;
}
interface DangerStyle {
  color: string;
  text: string;
  name: string;
  height: string;
}
interface Feature {
  properties: Record<string, unknown>;
  geometry: { type: 'Polygon'; coordinates: Position[][] } | { type: 'MultiPolygon'; coordinates: Position[][][] };
}

const SIZE = 1080;
const THUMBNAIL_SIZE = 96;
const MARGIN = 24;
const PADDING = 32;
const PIXELS_PER_DEGREE = 95;
const MAX_CITIES = 9;
// Alerta de tsunami: el mapa abarca las costas en peligro, sin acercarse más que en un sismo
const FIT_MARGIN = 110;
const MIN_PIXELS_PER_DEGREE = 10;
const NEAR_MEXICO_KM = 1000;
// Los mismos colores y nombres del panel de tsunamis del monitor, de mayor a menor peligro
const TSUNAMI_STYLE: Record<TsunamiLevel, DangerStyle> = {
  major: { color: '#d946ef', text: '#ffffff', name: 'Peligro extremo', height: 'Olas de más de 3 m' },
  warning: { color: '#e8131b', text: '#ffffff', name: 'Peligro alto', height: 'Olas de 1 a 3 m' },
  unknown: { color: '#ff8a1f', text: '#1a1006', name: 'Posible peligro', height: 'Altura por confirmar' },
  advisory: { color: '#ffe000', text: '#1a1606', name: 'Precaución', height: 'Olas de 0.3 a 1 m' },
  minor: { color: '#5ac8fa', text: '#06202c', name: 'Cambio leve del mar', height: 'Menos de 0.3 m' },
};
const TSUNAMI_ORDER: TsunamiLevel[] = ['major', 'warning', 'unknown', 'advisory', 'minor'];
const COLORS = {
  sea: '#0e141e', land: '#27342b', neighbor: '#222c24', border: 'rgba(180, 205, 190, 0.4)',
  panel: '#0b0f16', card: '#1c2941', head: '#30466f', muted: '#b7ccf2', epicenter: '#ff2222',
};

const DESIGN_DIR = path.join(process.cwd(), 'desing');
const LOGO_PATH = path.join(process.cwd(), 'public', 'logo.png');

let canvasModule: typeof import('@napi-rs/canvas') | null = null;
let logo: InstanceType<typeof import('@napi-rs/canvas').Image> | null = null;
/** La librería de dibujo se carga con el primer reporte: si faltara en un equipo, el monitor funciona igual */
function loadCanvas(): typeof import('@napi-rs/canvas') {
  if (!canvasModule) {
    const loaded: typeof import('@napi-rs/canvas') = createRequire(import.meta.url)('@napi-rs/canvas');
    // Cada grosor con su propio nombre: con el mismo, el lienzo siempre elige la negrita
    for (const weight of [400, 500, 700]) loaded.GlobalFonts.registerFromPath(path.join(DESIGN_DIR, 'fonts', `ubuntu-${weight}.woff2`), `Ubuntu ${weight}`);
    try {
      logo = new loaded.Image();
      logo.src = fs.readFileSync(LOGO_PATH);
    } catch (err) {
      // Sin el logo el reporte sale solo con el nombre
      logo = null;
      console.warn('[WhatsApp] No se pudo cargar el logo del reporte:', (err as Error).message);
    }
    canvasModule = loaded;
  }
  return canvasModule;
}

const maps = new Map<string, Feature[]>();
function loadMap(name: string): Feature[] {
  if (!maps.has(name)) maps.set(name, JSON.parse(fs.readFileSync(path.join(DESIGN_DIR, 'map', `${name}.json`), 'utf8')).features);
  return maps.get(name)!;
}

let coastFinder: CoastlineFinder | null = null;
/** La costa de un estado de México o de un país, como la dibuja el monitor */
function coastsOf(area: { country: string | null; name: string }, coast: TsunamiCoast): Position[][] {
  coastFinder ??= new CoastlineFinder({ features: loadMap('mx_states') }, { features: loadMap('america') });
  return coastFinder.find(area, coast);
}

const ringsOf = ({ geometry }: Feature): Position[][] => (geometry.type === 'Polygon' ? geometry.coordinates : geometry.coordinates.flat());

function isInsideRing(lon: number, lat: number, ring: Position[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Distancia (km) de un epicentro al territorio mexicano; 0 si está dentro */
export function distanceToMexicoKm(lat: number, lon: number): number {
  let best = Infinity;
  for (const ring of loadMap('mx_states').flatMap(ringsOf)) {
    if (isInsideRing(lon, lat, ring)) return 0;
    for (const [x, y] of ring) best = Math.min(best, greatCircleKm(lat, lon, y, x));
  }
  return best;
}

const font = (size: number, weight = 400) => `${size}px "Ubuntu ${weight}"`;

/** Divide un texto en renglones que quepan en el ancho dado, con la fuente actual */
function wrapText(ctx: SKRSContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  for (const word of text.split(/\s+/)) {
    const joined = lines.length ? `${lines[lines.length - 1]} ${word}` : word;
    if (lines.length && ctx.measureText(joined).width <= width) lines[lines.length - 1] = joined;
    else lines.push(word);
  }
  return lines;
}

/** El peligro mayor en las costas de México o, si no las incluye, en las demás */
function topLevel(tsunami: NonNullable<ReportImageData['tsunami']>): TsunamiLevel {
  const mexican = tsunami.areas.filter(({ country }) => country === 'MX');
  const areas = mexican.length > 0 ? mexican : tsunami.areas;
  return TSUNAMI_ORDER.find((level) => areas.some((area) => area.level === level)) ?? 'unknown';
}

/** Las costas de México en peligro y, si está cerca, el epicentro */
function tsunamiView(quake: ReportImageData, tsunami: NonNullable<ReportImageData['tsunami']>, height: number): MapView {
  const mexican = tsunami.areas.filter(({ country }) => country === 'MX');
  const dangerous = mexican.filter(({ level }) => level !== 'minor');
  const points = (dangerous.length > 0 ? dangerous : mexican).flatMap((area) => coastsOf(area, tsunami.coast).flat());
  if (points.length === 0 || distanceToMexicoKm(quake.latitude, quake.longitude) < NEAR_MEXICO_KM) points.push([quake.longitude, quake.latitude]);
  const lons = points.map(([lon]) => lon);
  const lats = points.map(([, lat]) => lat);
  const [west, east, south, north] = [Math.min(...lons), Math.max(...lons), Math.min(...lats), Math.max(...lats)];
  const lat = (south + north) / 2;
  const cos = Math.cos((lat * Math.PI) / 180);
  const fit = Math.min((SIZE - FIT_MARGIN * 2) / Math.max((east - west) * cos, 0.01), (height - FIT_MARGIN * 2) / Math.max(north - south, 0.01));
  return { lat, lon: (west + east) / 2, pixelsPerDegree: Math.max(MIN_PIXELS_PER_DEGREE, Math.min(PIXELS_PER_DEGREE, fit)), height };
}

function drawMap(ctx: SKRSContext2D, quake: ReportImageData, view: MapView, reserved: Box[]): void {
  const cos = Math.cos((view.lat * Math.PI) / 180);
  const xOf = (lon: number) => SIZE / 2 + (lon - view.lon) * cos * view.pixelsPerDegree;
  const yOf = (lat: number) => view.height / 2 - (lat - view.lat) * view.pixelsPerDegree;

  const drawLand = (name: string, color: string, lineWidth: number) => {
    ctx.fillStyle = color;
    ctx.strokeStyle = COLORS.border;
    ctx.lineWidth = lineWidth;
    for (const feature of loadMap(name)) {
      ctx.beginPath();
      for (const ring of ringsOf(feature)) {
        ring.forEach(([lon, lat], i) => (i ? ctx.lineTo(xOf(lon), yOf(lat)) : ctx.moveTo(xOf(lon), yOf(lat))));
        ctx.closePath();
      }
      ctx.fill('evenodd');
      ctx.stroke();
    }
  };
  ctx.fillStyle = COLORS.sea;
  ctx.fillRect(0, 0, SIZE, SIZE);
  drawLand('america', COLORS.neighbor, 1.5);
  drawLand('mx_states', COLORS.land, 2);
  if (quake.tsunami) drawCoasts(ctx, quake.tsunami, xOf, yOf);

  // En un tsunami lejano el epicentro queda fuera del mapa
  const x = xOf(quake.longitude);
  const y = yOf(quake.latitude);
  const isVisible = x > 40 && x < SIZE - 40 && y > 40 && y < view.height - 40;
  drawCities(ctx, quake, view.height, xOf, yOf, isVisible ? [...reserved, [x - 50, y - 50, x + 50, y + 50]] : reserved);
  if (isVisible) drawEpicenter(ctx, x, y);
}

/** Cada costa con el color de su peligro; las más peligrosas encima */
function drawCoasts(ctx: SKRSContext2D, tsunami: NonNullable<ReportImageData['tsunami']>, xOf: (lon: number) => number, yOf: (lat: number) => number): void {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const areas = [...tsunami.areas].sort((a, b) => TSUNAMI_ORDER.indexOf(b.level) - TSUNAMI_ORDER.indexOf(a.level));
  for (const area of areas) {
    for (const line of coastsOf(area, tsunami.coast)) {
      ctx.beginPath();
      line.forEach(([lon, lat], i) => (i ? ctx.lineTo(xOf(lon), yOf(lat)) : ctx.moveTo(xOf(lon), yOf(lat))));
      ctx.strokeStyle = COLORS.panel;
      ctx.lineWidth = 14;
      ctx.stroke();
      ctx.strokeStyle = TSUNAMI_STYLE[area.level].color;
      ctx.lineWidth = 8;
      ctx.stroke();
    }
  }
}

/** Espacio de la leyenda de colores, arriba a la derecha */
function legendBox(ctx: SKRSContext2D, tsunami: NonNullable<ReportImageData['tsunami']>): Box | null {
  const levels = TSUNAMI_ORDER.filter((level) => tsunami.areas.some((area) => area.level === level));
  if (levels.length === 0) return null;
  ctx.font = font(26, 500);
  const width = Math.max(...levels.map((level) => ctx.measureText(TSUNAMI_STYLE[level].name).width)) + 86;
  return [SIZE - MARGIN - width, MARGIN, SIZE - MARGIN, MARGIN + levels.length * 40 + 24];
}

function drawLegend(ctx: SKRSContext2D, tsunami: NonNullable<ReportImageData['tsunami']>, [left, top, right, bottom]: Box): void {
  const levels = TSUNAMI_ORDER.filter((level) => tsunami.areas.some((area) => area.level === level));
  ctx.fillStyle = COLORS.panel;
  ctx.beginPath();
  ctx.roundRect(left, top, right - left, bottom - top, 16);
  ctx.fill();
  ctx.font = font(26, 500);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  levels.forEach((level, i) => {
    const y = top + 32 + i * 40;
    ctx.fillStyle = TSUNAMI_STYLE[level].color;
    ctx.beginPath();
    ctx.roundRect(left + 18, y - 5, 34, 10, 5);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillText(TSUNAMI_STYLE[level].name, left + 66, y);
  });
  ctx.textBaseline = 'alphabetic';
}

/** Capitales y ciudades grandes, de la más cercana a la más lejana, sin que se encimen sus nombres */
/** @param reserved lo que los nombres no deben tapar, como la X del epicentro */
function drawCities(ctx: SKRSContext2D, quake: ReportImageData, height: number, xOf: (lon: number) => number, yOf: (lat: number) => number, reserved: Box[]): void {
  const overlaps = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
  const taken: Box[] = [[0, 0, 360, 100], ...reserved]; // el logo y el nombre del monitor
  const distance = (city: { lat: number; lon: number }) => greatCircleKm(quake.latitude, quake.longitude, city.lat, city.lon);

  const fits = (box: Box) => box[0] >= 10 && box[1] >= 10 && box[2] <= SIZE - 10 && box[3] <= height - 10 && !taken.some((other) => overlaps(box, other));

  ctx.font = font(26, 500);
  ctx.textBaseline = 'middle';
  let drawn = 0;
  for (const city of [...MAP_CITIES].sort((a, b) => distance(a) - distance(b))) {
    const x = xOf(city.lon);
    const y = yOf(city.lat);
    const width = ctx.measureText(city.name).width;
    // El nombre va a la derecha del punto o, si ahí estorba, a la izquierda
    const placements: [Box, number, CanvasTextAlign][] = [
      [[x - 10, y - 20, x + width + 24, y + 20], x + 14, 'left'],
      [[x - width - 24, y - 20, x + 10, y + 20], x - 14, 'right'],
    ];
    const placement = placements.find(([box]) => fits(box));
    if (!placement) continue;
    const [box, textX, align] = placement;
    taken.push(box);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = COLORS.panel;
    ctx.lineWidth = 6;
    ctx.lineJoin = 'round';
    ctx.textAlign = align;
    ctx.strokeText(city.name, textX, y);
    ctx.fillText(city.name, textX, y);
    if (++drawn === MAX_CITIES) break;
  }
  ctx.textBaseline = 'alphabetic';
}

/** La misma X roja con borde blanco del monitor */
function drawEpicenter(ctx: SKRSContext2D, x: number, y: number): void {
  const arm = 34;
  ctx.lineCap = 'round';
  for (const [color, width] of [['#ffffff', 24], [COLORS.epicenter, 13]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(x - arm, y - arm);
    ctx.lineTo(x + arm, y + arm);
    ctx.moveTo(x + arm, y - arm);
    ctx.lineTo(x - arm, y + arm);
    ctx.stroke();
  }
}

function drawMetric(ctx: SKRSContext2D, x: number, y: number, width: number, label: string, value: string, unit: string, color: string): void {
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffffff';
  ctx.font = font(30);
  ctx.fillText(label, x, y + 28);
  ctx.font = font(80, 500);
  ctx.fillText(value, x, y + 106);
  const valueWidth = ctx.measureText(value).width;
  ctx.font = font(40, 500);
  ctx.fillText(unit, x + valueWidth + 6, y + 106);
  ctx.fillStyle = color;
  ctx.fillRect(x + width - 26, y + 46, 26, 62);
}

/** Tarjeta de datos sobre el borde inferior */
function drawCard(ctx: SKRSContext2D, quake: ReportImageData): void {
  const { top, lines } = cardLayout(ctx, quake);
  const width = SIZE - MARGIN * 2;
  const danger = quake.tsunami && TSUNAMI_STYLE[topLevel(quake.tsunami)];

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(MARGIN, top, width, SIZE - MARGIN - top, 24);
  ctx.clip();
  ctx.fillStyle = COLORS.card;
  ctx.fillRect(MARGIN, top, width, SIZE);
  ctx.fillStyle = danger ? danger.color : COLORS.head;
  ctx.fillRect(MARGIN, top, width, 66);
  ctx.restore();

  ctx.fillStyle = danger ? danger.text : '#ffffff';
  ctx.textAlign = 'center';
  ctx.font = font(32, 700);
  ctx.fillText(quake.title, SIZE / 2, top + 45);

  const left = MARGIN + PADDING;
  let y = top + 66 + PADDING - 8;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffffff';
  ctx.font = font(46, 700);
  for (const line of lines) ctx.fillText(line, left, (y += 50));
  ctx.fillStyle = COLORS.muted;
  ctx.font = font(30);
  ctx.fillText(quake.timeText, left, (y += 46));

  y += 24;
  drawMetric(ctx, left, y, 240, 'Magnitud', quake.magnitude.toFixed(1), '', magnitudeColor(quake.magnitude));
  drawMetric(ctx, left + 276, y, 284, 'Profundidad', String(Math.round(quake.depth)), 'km', depthColor(quake.depth));

  const boxLeft = left + 596;
  const boxWidth = SIZE - MARGIN - PADDING - boxLeft;
  if (danger) drawDanger(ctx, boxLeft, y, boxWidth, danger);
  else drawIntensity(ctx, quake, boxLeft, y, boxWidth);
}

/** El peligro de tsunami en el lugar de la intensidad */
function drawDanger(ctx: SKRSContext2D, boxLeft: number, y: number, boxWidth: number, danger: DangerStyle): void {
  ctx.fillStyle = danger.color;
  ctx.beginPath();
  ctx.roundRect(boxLeft, y, boxWidth, 112, 20);
  ctx.fill();
  ctx.fillStyle = danger.text;
  ctx.textAlign = 'left';
  for (let size = 36; size >= 20; size -= 2) {
    ctx.font = font(size, 700);
    if (ctx.measureText(danger.name).width <= boxWidth - 40) break;
  }
  ctx.fillText(danger.name, boxLeft + 20, y + 52);
  ctx.font = font(25);
  ctx.fillText(danger.height, boxLeft + 20, y + 88);
}

function drawIntensity(ctx: SKRSContext2D, quake: ReportImageData, boxLeft: number, y: number, boxWidth: number): void {
  const theme = panelTheme(quake.intensity);
  ctx.fillStyle = theme.bg;
  ctx.beginPath();
  ctx.roundRect(boxLeft, y, boxWidth, 112, 20);
  ctx.fill();
  ctx.fillStyle = theme.text;
  ctx.font = font(30, 700);
  ctx.fillText('Intensidad', boxLeft + 20, y + 52);
  ctx.font = font(23);
  ctx.fillText('máxima estimada', boxLeft + 20, y + 84);
  ctx.textAlign = 'right';
  ctx.font = font(64, 500);
  ctx.fillText(quake.intensityText, boxLeft + boxWidth - 20, y + 80);
}

function cardLayout(ctx: SKRSContext2D, quake: ReportImageData): { top: number; lines: string[] } {
  ctx.font = font(46, 700);
  const lines = wrapText(ctx, quake.place, SIZE - (MARGIN + PADDING) * 2).slice(0, 3);
  return { top: SIZE - MARGIN - (66 + PADDING - 8 + lines.length * 50 + 46 + 24 + 112 + PADDING), lines };
}

export function renderReportImage(quake: ReportImageData): { image: Buffer; thumbnail: Buffer; size: number } {
  const { createCanvas } = loadCanvas();
  const canvas = createCanvas(SIZE, SIZE);
  const ctx = canvas.getContext('2d');
  const { top } = cardLayout(ctx, quake);
  const legend = quake.tsunami ? legendBox(ctx, quake.tsunami) : null;
  const view = quake.tsunami
    ? tsunamiView(quake, quake.tsunami, top)
    : { lat: quake.latitude, lon: quake.longitude, pixelsPerDegree: PIXELS_PER_DEGREE, height: top };
  drawMap(ctx, quake, view, legend ? [legend] : []);

  // Logo y nombre del monitor
  ctx.font = font(34, 700);
  const name = 'SismosMex';
  const logoSize = logo ? 38 : 0;
  const logoGap = logo ? 12 : 0;
  ctx.fillStyle = COLORS.panel;
  ctx.beginPath();
  ctx.roundRect(MARGIN, MARGIN, ctx.measureText(name).width + logoSize + logoGap + 44, 62, 16);
  ctx.fill();
  if (logo) ctx.drawImage(logo, MARGIN + 18, MARGIN + 12, logoSize, logoSize);
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'left';
  ctx.fillText(name, MARGIN + 22 + logoSize + logoGap, MARGIN + 43);

  if (quake.tsunami && legend) drawLegend(ctx, quake.tsunami, legend);
  drawCard(ctx, quake);

  const small = createCanvas(THUMBNAIL_SIZE, THUMBNAIL_SIZE);
  small.getContext('2d').drawImage(canvas, 0, 0, THUMBNAIL_SIZE, THUMBNAIL_SIZE);
  return { image: canvas.toBuffer('image/jpeg', 92), thumbnail: small.toBuffer('image/jpeg', 60), size: SIZE };
}
