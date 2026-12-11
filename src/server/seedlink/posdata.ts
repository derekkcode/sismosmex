/**
 yaaa dejen de stalkear me exita mucho jejeje
 */

import type { IncomingMessage, ServerResponse } from 'http';

export const POSDATA = 'les gustan mis endpoints?... o porque los ven tanto, bastaa me chiveo mil jeje uwu #descubierto #chasepa ';

/** Pone el encabezado X-Posdata (sirve para cualquier tipo de respuesta) */
export function setPosdataHeader(res: ServerResponse): void {
  if (!res.headersSent) res.setHeader('X-Posdata', POSDATA);
}

/** Agrega la posdata a una respuesta JSON: campo en objetos, sin tocar listas ni valores sueltos */
export function withPosdata(data: unknown): unknown {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    return { ...(data as Record<string, unknown>), posdata: POSDATA };
  }
  return data;
}

/**
 * Una persona abrió el endpoint directo en el navegador. Solo los navegadores mandan
 * Sec-Fetch-Dest: document al abrir una página; fetch, curl y las apps no, así que a ellos no les cambia nada.
 */
export function isBrowserVisit(req: IncomingMessage): boolean {
  if (req.headers['sec-fetch-dest'] !== 'document') return false;
  return !new URL(req.url || '/', 'http://localhost').searchParams.has('raw');
}

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);

// ─── Letras de 8 bits ──────────────────────────────────────────────────────────

/** Letras de 5×7 píxeles: 7 filas de 5 píxeles cada una (1 = píxel encendido) */
const FONT_ROWS: Record<string, string> = {
  A: '01110 10001 10001 10001 11111 10001 10001',
  B: '11110 10001 10001 11110 10001 10001 11110',
  C: '01110 10001 10000 10000 10000 10001 01110',
  D: '11100 10010 10001 10001 10001 10010 11100',
  E: '11111 10000 10000 11110 10000 10000 11111',
  F: '11111 10000 10000 11110 10000 10000 10000',
  G: '01110 10001 10000 10111 10001 10001 01111',
  H: '10001 10001 10001 11111 10001 10001 10001',
  I: '01110 00100 00100 00100 00100 00100 01110',
  J: '00111 00010 00010 00010 00010 10010 01100',
  K: '10001 10010 10100 11000 10100 10010 10001',
  L: '10000 10000 10000 10000 10000 10000 11111',
  M: '10001 11011 10101 10101 10001 10001 10001',
  N: '10001 10001 11001 10101 10011 10001 10001',
  O: '01110 10001 10001 10001 10001 10001 01110',
  P: '11110 10001 10001 11110 10000 10000 10000',
  Q: '01110 10001 10001 10001 10101 10010 01101',
  R: '11110 10001 10001 11110 10100 10010 10001',
  S: '01111 10000 10000 01110 00001 00001 11110',
  T: '11111 00100 00100 00100 00100 00100 00100',
  U: '10001 10001 10001 10001 10001 10001 01110',
  V: '10001 10001 10001 10001 10001 01010 00100',
  W: '10001 10001 10001 10101 10101 10101 01010',
  X: '10001 10001 01010 00100 01010 10001 10001',
  Y: '10001 10001 10001 01010 00100 00100 00100',
  Z: '11111 00001 00010 00100 01000 10000 11111',
  '0': '01110 10001 10011 10101 11001 10001 01110',
  '1': '00100 01100 00100 00100 00100 00100 01110',
  '2': '01110 10001 00001 00010 00100 01000 11111',
  '3': '11111 00010 00100 00010 00001 10001 01110',
  '4': '00010 00110 01010 10010 11111 00010 00010',
  '5': '11111 10000 11110 00001 00001 10001 01110',
  '6': '00110 01000 10000 11110 10001 10001 01110',
  '7': '11111 00001 00010 00100 01000 01000 01000',
  '8': '01110 10001 10001 01110 10001 10001 01110',
  '9': '01110 10001 10001 01111 00001 00010 01100',
  '?': '01110 10001 00001 00010 00100 00000 00100',
  '!': '00100 00100 00100 00100 00100 00000 00100',
  '.': '00000 00000 00000 00000 00000 01100 01100',
  ',': '00000 00000 00000 00000 01100 00100 01000',
  ':': '00000 01100 01100 00000 01100 01100 00000',
  '-': '00000 00000 00000 11111 00000 00000 00000',
  _: '00000 00000 00000 00000 00000 00000 11111',
  '/': '00000 00001 00010 00100 01000 10000 00000',
  '#': '01010 01010 11111 01010 11111 01010 01010',
  "'": '01100 00100 01000 00000 00000 00000 00000',
  '{': '00110 01000 01000 10000 01000 01000 00110',
  '}': '01100 00010 00010 00001 00010 00010 01100',
  ' ': '00000 00000 00000 00000 00000 00000 00000',
};
const FONT: Record<string, string[]> = Object.fromEntries(
  Object.entries(FONT_ROWS).map(([ch, rows]) => [ch, rows.split(' ')]),
);

/** Las minúsculas se dibujan como mayúsculas y los acentos se quitan */
const glyphKey = (ch: string) => ch.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase();

/** Caracteres sin letra de 8 bits (se dibujarían como "?") */
export function missingGlyphs(text: string): string {
  return [...new Set(Array.from(text).filter((ch) => !FONT[glyphKey(ch)]))].join('');
}

const CELL_W = 6; // 5 píxeles de letra + 1 de separación
const CELL_H = 10; // 7 píxeles de letra + 3 entre renglones
const GREEN = '#00e436';

/** Dibuja texto con letras de píxeles en un SVG nítido: sin scripts ni fuentes externas */
function pixelText(lines: string[], scale: number, label?: string): string {
  const d: string[] = [];
  let cols = 0;
  lines.forEach((line, row) => {
    const chars = Array.from(line);
    chars.forEach((ch, col) => {
      (FONT[glyphKey(ch)] ?? FONT['?']).forEach((bits, y) => {
        for (const lit of bits.matchAll(/1+/g)) {
          const w = lit[0].length;
          d.push(`M${col * CELL_W + (lit.index ?? 0)} ${row * CELL_H + y}h${w}v1h-${w}z`);
        }
      });
    });
    cols = Math.max(cols, chars.length);
  });
  const width = cols * CELL_W - 1;
  const height = lines.length * CELL_H - 3;
  const a11y = label ? `role="img" aria-label="${escapeHtml(label)}"` : 'aria-hidden="true"';
  return `<svg viewBox="0 0 ${width} ${height}" width="${width * scale}" height="${height * scale}" shape-rendering="crispEdges" ${a11y}><path fill="${GREEN}" d="${d.join('')}"/></svg>`;
}

/** Reparte las palabras en renglones de hasta maxCols letras */
function wrapWords(text: string, maxCols: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const candidate = line ? `${line} ${word}` : word;
    if (line && Array.from(candidate).length > maxCols) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** Solo las letras de la posdata, verdes y en grande */
const BIG_POSDATA = pixelText(wrapWords(POSDATA, 16), 10, POSDATA.trim());
/** Iconito {} para ir al JSON */
const JSON_ICON = pixelText(['{}'], 3);

/** Página súper básica: las letras de la posdata y un iconito para ver el JSON */
export function posdataPage(req: IncomingMessage): string {
  const url = new URL(req.url || '/', 'http://localhost');
  const route = `${req.method || 'GET'} ${url.pathname}`;
  url.searchParams.set('raw', '1');
  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>posdata · ${escapeHtml(route)}</title>
<style>
  html, body { margin: 0; background: #000; }
  body { min-height: 100vh; display: grid; place-items: center; }
  main { width: min(90vw, 1000px); padding: 48px 0; }
  main svg { display: block; width: 100%; height: auto; }
  a { position: fixed; top: 16px; right: 16px; }
  a svg { display: block; }
</style>
</head>
<body>
<main>${BIG_POSDATA}</main>
<a href="${escapeHtml(url.pathname + url.search)}" aria-label="Ver JSON" title="Ver JSON">${JSON_ICON}</a>
</body>
</html>`;
}

function finish(req: IncomingMessage, res: ServerResponse, statusCode: number, json: () => string): void {
  res.statusCode = statusCode;
  setPosdataHeader(res);
  res.setHeader('Vary', 'Sec-Fetch-Dest');
  if (isBrowserVisit(req)) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(posdataPage(req));
    return;
  }
  res.setHeader('Content-Type', 'application/json');
  res.end(json());
}

/** Envía un JSON con la posdata (y solo la posdata en grande si lo abre una persona en el navegador) */
export function sendJsonWithPosdata(req: IncomingMessage, res: ServerResponse, statusCode: number, data: unknown): void {
  finish(req, res, statusCode, () => JSON.stringify(withPosdata(data)));
}

/** Igual, para un archivo JSON que se manda tal cual */
export function sendJsonTextWithPosdata(req: IncomingMessage, res: ServerResponse, statusCode: number, json: string): void {
  finish(req, res, statusCode, () => json);
}
