/*
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
 * █                                                        █
 * █  les gustan mis endpoints?... o porque los ven tanto,  █    ▄██▄██▄
 * █  bastaa me chiveo mil jeje uwu #descubierto #chasepa   █    ▀█████▀
 * █                                                     ▼  █      ▀█▀
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 */
/**
 * Mapa clásico: el mar de un solo color, la tierra verde y límites delgados. Se elige en Ajustes y se usa igual que
 * MapLayers (map-layers.js), que es el mapa de siempre
 */

import { clipToPath, onMap } from './map-layers.js';
import { CoastlineFinder } from './tsunami-coasts.js';

const LAND = '#27342b';
const BORDER = 'rgba(180, 205, 190, 0.40)';
const SEA = '#0e141e';

// En el orden en que se dibujan: cada mapa tapa a los anteriores
const MAPS = [
  { name: 'america', path: '/desing/map/america.json', fill: '#222c24', stroke: 'rgba(150, 180, 165, 0.25)', width: 0.75 },
  { name: 'usa', path: '/desing/map/usa.json', fill: '#202a22', stroke: 'rgba(160, 185, 170, 0.20)', width: 0.75 },
  { name: 'centroamerica', path: '/desing/map/centroamerica.json', fill: LAND, stroke: BORDER, width: 0.8 },
  { name: 'cuba', path: '/desing/map/cuba.json', fill: LAND, stroke: BORDER, width: 0.8 },
  { name: 'mexico', path: '/desing/map/mx_states.json', fill: LAND, stroke: BORDER, width: 0.95 },
];
// Países con estaciones: ahí también se colorean las intensidades
const SHAKING_COUNTRIES = new Set(['Guatemala', 'Belize', 'El Salvador', 'Honduras', 'Nicaragua', 'Costa Rica', 'Panama']);

const ringsOf = ({ geometry }) => (geometry?.type === 'Polygon' ? geometry.coordinates : geometry?.type === 'MultiPolygon' ? geometry.coordinates.flat() : [])
  .filter((ring) => ring?.length >= 3);

/** Agrega un anillo al trazo, en coordenadas del mapa (x = longitud · cos, y = -latitud) */
function addRing(path, ring, cos) {
  ring.forEach(([lon, lat], i) => (i === 0 ? path.moveTo(lon * cos, -lat) : path.lineTo(lon * cos, -lat)));
  path.closePath();
  return path;
}

export class ClassicMap {
  colors = { land: LAND, line: BORDER, nearLand: '#222c24', nearLine: 'rgba(150, 180, 165, 0.25)' };

  /** @param {() => void} onChange avisa que hay algo nuevo que dibujar */
  constructor(onChange = () => {}) {
    this.onChange = onChange;
    this.maps = {};
    this.paths = new Map(); // trazos de cada mapa, listos para dibujar
    this.finder = null;
  }

  async load() {
    await Promise.all(MAPS.map(async ({ name, path }) => {
      try {
        const response = await fetch(path);
        if (!response.ok) return;
        this.maps[name] = await response.json();
        this.paths.clear();
        this.onChange();
      } catch { /* los demás mapas se dibujan sin este */ }
    }));
  }

  lineWidth() {
    return 0.85;
  }

  /** Guarda lo que devuelve `build` hasta que llega otro mapa */
  cached(key, build) {
    if (!this.paths.has(key)) this.paths.set(key, build());
    return this.paths.get(key);
  }

  /** Tierra donde se colorean las intensidades: México y Centroamérica */
  shakingLand(cos) {
    return this.cached('shaking', () => {
      const path = new Path2D();
      const countries = (this.maps.america?.features || []).filter((f) => SHAKING_COUNTRIES.has(f.properties?.name));
      for (const feature of [...(this.maps.mexico?.features || []), ...countries]) {
        for (const ring of ringsOf(feature)) addRing(path, ring, cos);
      }
      return path;
    });
  }

  drawSea(ctx, { left, top, right, bottom }) {
    ctx.fillStyle = SEA;
    ctx.fillRect(left, top, right - left, bottom - top);
  }

  drawLand(ctx, view) {
    onMap(ctx, view, (px) => {
      for (const { name, fill, stroke, width } of MAPS) {
        ctx.fillStyle = fill;
        ctx.strokeStyle = stroke;
        ctx.lineWidth = width * px;
        const rings = this.cached(name, () => (this.maps[name]?.features || []).flatMap(ringsOf).map((ring) => addRing(new Path2D(), ring, view.cos)));
        for (const ring of rings) {
          ctx.fill(ring);
          ctx.stroke(ring);
        }
      }
    });
  }

  /** Las fronteras ya van con la tierra: solo se repiten encima de las intensidades de un sismo */
  drawLines(ctx, view, overShaking) {
    if (!overShaking) return;
    onMap(ctx, view, (px) => {
      ctx.strokeStyle = BORDER;
      ctx.lineWidth = 0.95 * px;
      ctx.stroke(this.shakingLand(view.cos));
    });
  }

  clipToLand(ctx, view) {
    clipToPath(ctx, view, this.shakingLand(view.cos));
    return true;
  }

  coastOf(area, side) {
    const { mexico, america } = this.maps;
    if (!mexico || !america) return [];
    this.finder ??= new CoastlineFinder(mexico, america);
    return this.finder.find(area, side);
  }
}
