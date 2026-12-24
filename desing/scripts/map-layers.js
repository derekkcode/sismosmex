/*
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
 * █                                                        █
 * █  les gustan mis endpoints?... o porque los ven tanto,  █    ▄██▄██▄
 * █  bastaa me chiveo mil jeje uwu #descubierto #chasepa   █    ▀█████▀
 * █                                                     ▼  █      ▀█▀
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 */
/**
 * Mapa base del monitor: el mar con su relieve, la tierra, los lagos y los límites, como en los monitores japoneses.
 * Los archivos se arman con scripts/build-map.py a partir de datos del INEGI, la Secretaría de Agricultura, Natural
 * Earth y la NOAA.
 *
 * Las funciones de dibujo reciben la vista del mapa (`mapView` en monitor-engine.js): dónde queda en el lienzo el punto
 * 0° N 0° E (`x`, `y`), los píxeles que mide un grado (`scale`), la relación entre longitud y latitud (`cos`) y los
 * límites de lo que se dibuja, en píxeles (`left`, `top`, `right`, `bottom`) y en grados (`west`, `east`, `north`, `south`).
 */

import { isPacificSide } from './tsunami-coasts.js';

const COLORS = {
  land: '#3b4338', // México y los países con estaciones
  nearLand: '#2c3429', // los demás países
  line: '#d6ddfb', // costas, fronteras y estados
  thinLine: '#c4cbe0', // distritos, departamentos y orillas de los lagos
  nearLine: '#5f6863', // costas y fronteras de los demás países
  water: '#2a364e', // lagos
  sea: '#1c2534', // mientras carga el relieve
};

// Colores del mar, de la orilla (0) a las fosas más hondas (255)
const SEA_SHADES = [[0, 0x2a364e], [71, 0x242f41], [141, 0x1c2534], [206, 0x161c28], [255, 0x10151f]];

// Relieve del mar: la esquina noroeste de la imagen y cuántos grados mide cada píxel. El del mundo no llega a los polos:
// se difumina en sus últimos `fade` renglones para que no se note dónde termina
const SEA_FLOORS = {
  region: { path: '/desing/map/sea-floor.webp', west: -142.0167, north: 48.9833, cols: 1680, rows: 1060, cell: 0.05 },
  world: { path: '/desing/map/sea-floor-world.webp', west: -180.1167, north: 84.8833, cols: 1440, rows: 600, cell: 0.25, fade: 48 },
};
const GEOGRAPHY_PATH = '/desing/map/geography.json';
const RETRY_MS = [2000, 8000]; // sin este archivo no hay mapa: si falla la descarga se intenta otra vez

// Grosor de las líneas: crece con el acercamiento, como si estuvieran pintadas en el mapa. Las delgadas además se
// atenúan de lejos (`faint` píxeles por grado) y se ven completas de cerca (`clear`), para que resalten los estados
const LINE = { perDeg: 0.036, min: 0.9, max: 4.7, thin: 0.6, faint: 10, clear: 55, minAlpha: 0.35 };
const NEAR_LINE_WIDTH = 0.8;

// De lejos se dibujan menos puntos: lo que se puede apartar una línea, en píxeles de la pantalla, sin que se note
const DETAIL_PX = 0.7;

/** Dibuja en las coordenadas del mapa (x = longitud · cos, y = -latitud). `draw` recibe cuántas mide un píxel */
export function onMap(ctx, { x, y, scale }, draw) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  draw(1 / scale);
  ctx.restore();
}

/** Lo que se dibuje después queda solo dentro del trazo, que va en las coordenadas del mapa */
export function clipToPath(ctx, { x, y, scale }, path, rule = 'nonzero') {
  const transform = ctx.getTransform();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.clip(path, rule);
  ctx.setTransform(transform);
}

/** true si el relieve de la región cubre toda la vista: no hace falta el del mundo */
function fitsRegion({ west, east, north, south }) {
  const { region } = SEA_FLOORS;
  return west >= region.west && east <= region.west + region.cols * region.cell
    && north <= region.north && south >= region.north - region.rows * region.cell;
}

/** Imagen de grises con los colores del mar */
function paintSea(image, fade = 0) {
  const shades = new Uint32Array(256);
  for (let gray = 0; gray < 256; gray++) {
    const next = Math.max(1, SEA_SHADES.findIndex(([level]) => gray <= level));
    const [from, dark] = [SEA_SHADES[next - 1], SEA_SHADES[next]];
    const weight = (gray - from[0]) / (dark[0] - from[0]);
    const channel = (shift) => Math.round(((from[1] >> shift) & 255) * (1 - weight) + ((dark[1] >> shift) & 255) * weight);
    shades[gray] = (255 << 24) | (channel(0) << 16) | (channel(8) << 8) | channel(16);
  }
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const colors = new Uint32Array(pixels.data.buffer);
  for (let i = 0; i < colors.length; i++) colors[i] = shades[colors[i] & 255];
  ctx.putImageData(pixels, 0, 0);
  if (fade > 0) {
    for (const [edge, inside] of [[0, fade], [canvas.height, canvas.height - fade]]) {
      const gradient = ctx.createLinearGradient(0, edge, 0, inside);
      gradient.addColorStop(0, COLORS.sea);
      gradient.addColorStop(1, `${COLORS.sea}00`);
      ctx.fillStyle = gradient;
      ctx.fillRect(0, Math.min(edge, inside), canvas.width, fade);
    }
  }
  return canvas;
}

/** Líneas de un archivo TopoJSON, como listas de puntos [lon, lat] */
function decodeLines({ arcs, transform: { scale, translate } }) {
  return arcs.map((arc) => {
    let x = 0;
    let y = 0;
    return arc.map(([dx, dy]) => {
      x += dx;
      y += dy;
      return [x * scale[0] + translate[0], y * scale[1] + translate[1]];
    });
  });
}

/** Límites de una línea, en grados */
function boundsOf(line) {
  const bounds = { west: Infinity, east: -Infinity, south: Infinity, north: -Infinity };
  for (const [lon, lat] of line) {
    bounds.west = Math.min(bounds.west, lon);
    bounds.east = Math.max(bounds.east, lon);
    bounds.south = Math.min(bounds.south, lat);
    bounds.north = Math.max(bounds.north, lat);
  }
  return bounds;
}

/** Cuánto se apartaría la línea al quitar cada uno de sus puntos (Douglas-Peucker); los extremos nunca se quitan */
function pointWeights(line, cos) {
  const weights = new Float32Array(line.length).fill(0);
  weights[0] = weights[line.length - 1] = Infinity;
  const pending = [[0, line.length - 1, Infinity]];
  while (pending.length > 0) {
    const [start, end, limit] = pending.pop();
    if (end - start < 2) continue;
    const [lon0, lat0] = line[start];
    const dx = (line[end][0] - lon0) * cos;
    const dy = line[end][1] - lat0;
    const length2 = dx * dx + dy * dy;
    let farthest = start + 1;
    let distance = -1;
    for (let i = start + 1; i < end; i++) {
      const px = (line[i][0] - lon0) * cos;
      const py = line[i][1] - lat0;
      const along = length2 > 0 ? Math.max(0, Math.min(1, (px * dx + py * dy) / length2)) : 0;
      const d = Math.hypot(px - along * dx, py - along * dy);
      if (d > distance) {
        distance = d;
        farthest = i;
      }
    }
    weights[farthest] = Math.min(limit, distance);
    pending.push([start, farthest, weights[farthest]], [farthest, end, weights[farthest]]);
  }
  return weights;
}

export class MapLayers {
  colors = COLORS;

  /** @param {() => void} onChange avisa que hay algo nuevo que dibujar */
  constructor(onChange = () => {}) {
    this.onChange = onChange;
    this.objects = null; // qué líneas forman la tierra, las costas, los estados…
    this.lines = [];
    this.bounds = [];
    this.weights = null; // qué tanto importa cada punto de cada línea
    this.latest = {}; // última vista que se dibujó y sus trazos
    this.seas = {}; // relieve del mar ya pintado; null mientras se descarga
  }

  async load() {
    this.loadSea('region');
    for (const retryMs of [...RETRY_MS, null]) {
      try {
        const response = await fetch(GEOGRAPHY_PATH);
        if (response.ok) {
          this.setGeography(await response.json());
          return;
        }
      } catch { /* se intenta otra vez */ }
      if (retryMs !== null) await new Promise((resolve) => setTimeout(resolve, retryMs));
    }
    console.warn('[MapLayers] No se pudo descargar el mapa');
  }

  setGeography(topology) {
    this.objects = topology.objects;
    this.lines = decodeLines(topology);
    this.bounds = this.lines.map(boundsOf);
    this.weights = null;
    this.latest = {};
    this.onChange();
  }

  /** Descarga una sola vez el relieve del mar; sin él el mar se ve de un solo color */
  loadSea(name) {
    if (name in this.seas) return;
    this.seas[name] = null;
    const image = new Image();
    image.onload = () => {
      this.seas[name] = paintSea(image, SEA_FLOORS[name].fade);
      this.onChange();
    };
    image.src = SEA_FLOORS[name].path;
  }

  /** Trazos de lo que abarca la vista, con el detalle que se alcanza a notar, en las coordenadas del mapa */
  pathsFor(view) {
    if (this.latest.view === view) return this.latest.paths;
    const { scale, cos, west, east, north, south } = view;
    const tolerance = DETAIL_PX / (scale * (window.devicePixelRatio || 1));
    this.weights ??= this.lines.map((line) => pointWeights(line, cos));
    // Nulo si la línea queda fuera de la vista
    const lines = this.lines.map((line, i) => {
      const bounds = this.bounds[i];
      if (bounds.west > east || bounds.east < west || bounds.south > north || bounds.north < south) return null;
      return line.filter((_, k) => this.weights[i][k] >= tolerance);
    });
    const { objects } = this;
    const areas = ({ arcs }) => {
      const path = new Path2D();
      for (const [ring] of arcs) {
        let started = false;
        for (const arc of ring) {
          const i = arc >= 0 ? arc : ~arc;
          // De una orilla fuera de la vista basta la recta entre sus extremos: tampoco pasa por la vista
          const points = lines[i] ?? [this.lines[i][0], this.lines[i].at(-1)];
          for (const [lon, lat] of arc >= 0 ? points : [...points].reverse()) {
            if (started) path.lineTo(lon * cos, -lat);
            else path.moveTo(lon * cos, -lat);
            started = true;
          }
        }
        path.closePath();
      }
      return path;
    };
    const strokes = (...groups) => {
      const path = new Path2D();
      for (const [i] of groups.flatMap((group) => group.geometries?.flatMap((g) => g.arcs) ?? group.arcs)) {
        lines[i]?.forEach(([lon, lat], k) => (k === 0 ? path.moveTo(lon * cos, -lat) : path.lineTo(lon * cos, -lat)));
      }
      return path;
    };
    const paths = {
      land: areas(objects.land),
      nearLand: areas(objects.nearLand),
      lakes: areas(objects.lakes),
      nearLakes: areas(objects.nearLakes),
      nearLines: strokes(objects.nearCoast, objects.nearBorder),
      districts: strokes(objects.district),
      states: strokes(objects.state),
      outline: strokes(objects.coast, objects.border),
    };
    this.latest = { view, paths };
    return paths;
  }

  /** Dibuja con los trazos del mapa, si ya cargó */
  withPaths(ctx, view, draw) {
    if (!this.objects) return;
    onMap(ctx, view, (px) => {
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      draw(this.pathsFor(view), px);
    });
  }

  /** `visible` es la parte de la vista que está en pantalla: el relieve del mundo solo se descarga si ahí hace falta */
  drawSea(ctx, view, visible = view) {
    ctx.fillStyle = COLORS.sea;
    ctx.fillRect(view.left, view.top, view.right - view.left, view.bottom - view.top);
    if (!fitsRegion(visible)) this.loadSea('world');

    const draw = (name, turn = 0) => {
      const { west, north, cols, rows, cell } = SEA_FLOORS[name];
      if (!this.seas[name]) return;
      ctx.drawImage(this.seas[name], view.x + (west + turn) * view.cos * view.scale, view.y - north * view.scale,
        cols * cell * view.cos * view.scale, rows * cell * view.scale);
    };
    ctx.save();
    ctx.imageSmoothingQuality = 'high';
    if (!fitsRegion(view)) {
      // Asia y Oceanía se ven del otro lado del Pacífico: el mundo da una vuelta más hacia el oeste
      draw('world', -360);
      draw('world');
    }
    draw('region');
    ctx.restore();
  }

  /** Grosor de costas, fronteras y estados en la vista, en píxeles */
  lineWidth({ scale }) {
    return Math.max(LINE.min, Math.min(LINE.max, LINE.perDeg * scale));
  }

  /** Países sin estaciones y, encima, México y Centroamérica con sus distritos y departamentos */
  drawLand(ctx, view) {
    this.withPaths(ctx, view, (paths, px) => {
      ctx.fillStyle = COLORS.nearLand;
      ctx.fill(paths.nearLand, 'evenodd');
      ctx.fillStyle = COLORS.water;
      ctx.fill(paths.nearLakes);
      ctx.strokeStyle = COLORS.nearLine;
      ctx.lineWidth = NEAR_LINE_WIDTH * px;
      ctx.stroke(paths.nearLines);
      ctx.stroke(paths.nearLakes);

      ctx.fillStyle = COLORS.land;
      ctx.fill(paths.land, 'evenodd');
      ctx.strokeStyle = COLORS.thinLine;
      ctx.lineWidth = this.lineWidth(view) * LINE.thin * px;
      ctx.globalAlpha = thinLineAlpha(view);
      ctx.stroke(paths.districts);
    });
  }

  /** Lagos, estados, fronteras y costas: van encima de las intensidades de un sismo */
  drawLines(ctx, view) {
    this.withPaths(ctx, view, (paths, px) => {
      const width = this.lineWidth(view) * px;
      ctx.strokeStyle = COLORS.line;
      ctx.lineWidth = width;
      ctx.stroke(paths.states);
      ctx.fillStyle = COLORS.water;
      ctx.fill(paths.lakes);
      ctx.strokeStyle = COLORS.thinLine;
      ctx.lineWidth = width * LINE.thin;
      ctx.globalAlpha = thinLineAlpha(view);
      ctx.stroke(paths.lakes);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = COLORS.line;
      ctx.lineWidth = width;
      ctx.stroke(paths.outline);
    });
  }

  /** Lo que se dibuje después queda solo en la tierra de México y Centroamérica. Falso si el mapa aún no carga */
  clipToLand(ctx, view) {
    if (!this.objects) return false;
    clipToPath(ctx, view, this.pathsFor(view).land, 'evenodd');
    return true;
  }

  /** Costa de una zona con alerta de tsunami (estado de México o país), como líneas; vacía si el mapa no la incluye */
  coastOf(area, side) {
    if (!this.objects) return [];
    const isMexico = area.country === 'MX';
    return [...this.objects.coast.geometries, ...this.objects.nearCoast.geometries]
      .filter(({ properties: { country, name } }) => country === area.country
        && (!isMexico || name === area.name || name.startsWith(`${area.name} de `)))
      .flatMap(({ arcs }) => arcs.map(([i]) => this.lines[i]))
      .filter((line) => isMexico || isPacificSide(...line[line.length >> 1]) === (side === 'pacific'));
  }
}

/** Opacidad de distritos, departamentos y orillas de los lagos en la vista */
function thinLineAlpha({ scale }) {
  const near = Math.max(0, Math.min(1, (scale - LINE.faint) / (LINE.clear - LINE.faint)));
  return LINE.minAlpha + (1 - LINE.minAlpha) * near;
}
