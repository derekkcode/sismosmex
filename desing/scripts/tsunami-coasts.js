/*
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
 * █                                                        █
 * █  les gustan mis endpoints?... o porque los ven tanto,  █    ▄██▄██▄
 * █  bastaa me chiveo mil jeje uwu #descubierto #chasepa   █    ▀█████▀
 * █                                                     ▼  █      ▀█▀
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 */
/**
 * Líneas de costa de los estados de México y de los países de América: los bordes de cada polígono
 * que no comparte con sus vecinos.
 */

// Distancia (grados) al país vecino desde la que un borde es frontera y no costa. El mapa de los estados de México
// no es el mismo que el de los países, así que sus fronteras difieren un poco más.
const BORDER_MARGIN = 0.04;
const MEXICO_BORDER_MARGIN = 0.12;

// Línea que separa las costas del Pacífico y del Atlántico en Centroamérica: [longitud, latitud]
const DIVIDE = [
  [-95, 17], [-92, 15.2], [-89, 14.3], [-87, 13.7], [-86, 12.6], [-85, 11.2], [-84, 10], [-82.6, 8.9], [-81, 8.7], [-80, 8.9], [-79, 9.2],
  [-78, 8.9], [-77.3, 8], [-76.5, 6],
];

export function isPacificSide(lon, lat) {
  if (lon < -115) return true;
  if (lat > 17) return false;
  if (lon <= DIVIDE[0][0]) return true;
  const next = DIVIDE.findIndex(([x]) => lon <= x);
  if (next === -1) return lat < -5 && lon < -66;
  const [x0, y0] = DIVIDE[next - 1];
  const [x1, y1] = DIVIDE[next];
  return lat < y0 + ((lon - x0) / (x1 - x0)) * (y1 - y0);
}

const outerRings = ({ type, coordinates }) => (type === 'Polygon' ? [coordinates[0]] : coordinates.map((polygon) => polygon[0]));
const pointKey = ([lon, lat]) => `${lon.toFixed(4)},${lat.toFixed(4)}`;
const edgeKey = (a, b) => [pointKey(a), pointKey(b)].sort().join('|');

function forEachEdge(feature, visit) {
  for (const ring of outerRings(feature.geometry)) {
    for (let i = 1; i < ring.length; i++) visit(ring[i - 1], ring[i], i === 1);
  }
}

function distanceToSegment([x, y], [x0, y0], [x1, y1]) {
  const length2 = (x1 - x0) ** 2 + (y1 - y0) ** 2;
  const along = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - x0) * (x1 - x0) + (y - y0) * (y1 - y0)) / length2));
  return Math.hypot(x - x0 - along * (x1 - x0), y - y0 - along * (y1 - y0));
}

/** Cuántas regiones usan cada borde */
function countEdges(features) {
  const uses = new Map();
  for (const feature of features) {
    forEachEdge(feature, (a, b) => {
      const key = edgeKey(a, b);
      uses.set(key, (uses.get(key) || 0) + 1);
    });
  }
  return uses;
}

/** Une los bordes seguidos que sí son costa */
function coastOf(feature, uses, isCoast) {
  const lines = [];
  let line = null;
  forEachEdge(feature, (a, b, startsRing) => {
    if (startsRing) line = null;
    if (uses.get(edgeKey(a, b)) > 1 || !isCoast([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2])) {
      line = null;
    } else if (line) {
      line.push(b);
    } else {
      line = [a, b];
      lines.push(line);
    }
  });
  return lines;
}

function boundsOf(feature) {
  const points = outerRings(feature.geometry).flat();
  const lons = points.map(([lon]) => lon);
  const lats = points.map(([, lat]) => lat);
  return [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
}

export class CoastlineFinder {
  constructor(mexico, america) {
    this.mexico = mexico.features;
    this.america = america.features;
    this.mexicoUses = countEdges(this.mexico);
    this.americaUses = countEdges(this.america);
    this.mexicoNeighbors = this.neighborEdges(this.findCountry('MX'));
  }

  findCountry(code) {
    return this.america.find((f) => code && f.properties['ISO3166-1-Alpha-2'] === code);
  }

  /** Bordes de otros países que pasan por la zona de uno: el mapa no siempre traza igual una frontera en ambos lados */
  neighborEdges(country) {
    const [west, south, east, north] = boundsOf(country);
    const isNear = ([lon, lat]) => lon >= west - 1 && lon <= east + 1 && lat >= south - 1 && lat <= north + 1;
    const edges = [];
    for (const other of this.america) {
      if (other !== country) forEachEdge(other, (a, b) => (isNear(a) || isNear(b)) && edges.push([a, b]));
    }
    return edges;
  }

  /** Costa de una zona de la alerta (estado de México o país); vacía si el mapa no la incluye */
  find(area, coast) {
    const isMexico = area.country === 'MX';
    const region = isMexico
      ? this.mexico.find(({ properties: { state_name: name } }) => name === area.name || name.startsWith(`${area.name} de `))
      : this.findCountry(area.country);
    if (!region) return [];

    const neighbors = isMexico ? this.mexicoNeighbors : this.neighborEdges(region);
    const margin = isMexico ? MEXICO_BORDER_MARGIN : BORDER_MARGIN;
    return coastOf(region, isMexico ? this.mexicoUses : this.americaUses, (point) =>
      (isMexico || isPacificSide(...point) === (coast === 'pacific')) && !neighbors.some(([a, b]) => distanceToSegment(point, a, b) < margin));
  }
}
