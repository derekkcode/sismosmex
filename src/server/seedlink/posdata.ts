/**
 * Easter egg: posdata en todas las respuestas de la API.
 * - Apps, fetch y curl reciben el mismo JSON de siempre: en los objetos va el campo "posdata" y en
 *   todas las respuestas el encabezado X-Posdata, para no romper a los clientes.
 * - Si una persona abre el endpoint directo en el navegador, ve la posdata en grande y abajo el JSON.
 *   Con ?raw=1 se ve el JSON puro.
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

/** Página con la posdata en grande y abajo la respuesta del endpoint tal cual */
export function posdataPage(req: IncomingMessage, statusCode: number, prettyJson: string): string {
  const url = new URL(req.url || '/', 'http://localhost');
  const path = escapeHtml(`${req.method || 'GET'} ${url.pathname}`);
  url.searchParams.set('raw', '1');
  const rawHref = escapeHtml(url.pathname + url.search);
  const posdata = escapeHtml(POSDATA.trim()).replace(/#[\p{L}\p{N}_]+/gu, (tag) => `<span class="tag">${tag}</span>`);

  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>posdata · ${path}</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; background: radial-gradient(circle at 20% 0%, #2e1065 0%, #0b1020 45%, #020617 100%); color: #e2e8f0; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  header { min-height: 88vh; display: flex; flex-direction: column; justify-content: center; padding: 6vh 6vw; }
  h1 { margin: 0; font-size: clamp(2.6rem, 7.5vw, 7.5rem); font-weight: 900; line-height: 1.02; letter-spacing: -0.03em; text-wrap: balance; background: linear-gradient(100deg, #f9a8d4, #f472b6 30%, #c084fc 60%, #38bdf8); -webkit-background-clip: text; background-clip: text; color: transparent; }
  h1 .tag { color: #f472b6; -webkit-text-fill-color: #f472b6; }
  .ps { margin: 0 0 2vh; font: 800 clamp(1rem, 2vw, 1.6rem) ui-monospace, Consolas, monospace; color: #a78bfa; letter-spacing: 0.2em; text-transform: uppercase; }
  main { padding: 0 6vw 8vh; }
  .meta { display: flex; flex-wrap: wrap; gap: 12px 20px; align-items: center; margin-bottom: 12px; font: 600 14px ui-monospace, Consolas, monospace; color: #94a3b8; }
  .meta a { color: #38bdf8; }
  pre { margin: 0; max-height: 75vh; overflow: auto; padding: 18px; border: 1px solid #1e293b; border-radius: 12px; background: rgba(2, 6, 23, 0.85); font: 13px/1.5 ui-monospace, Consolas, monospace; color: #cbd5e1; white-space: pre-wrap; word-break: break-word; }
</style>
</head>
<body>
<header>
  <p class="ps">P.D.</p>
  <h1>${posdata}</h1>
</header>
<main>
  <div class="meta"><span>${path} · ${statusCode}</span><a href="${rawHref}">ver JSON puro</a></div>
  <pre>${escapeHtml(prettyJson)}</pre>
</main>
</body>
</html>`;
}

function finish(req: IncomingMessage, res: ServerResponse, statusCode: number, compact: () => string, pretty: () => string): void {
  res.statusCode = statusCode;
  setPosdataHeader(res);
  res.setHeader('Vary', 'Sec-Fetch-Dest');
  if (isBrowserVisit(req)) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(posdataPage(req, statusCode, pretty()));
    return;
  }
  res.setHeader('Content-Type', 'application/json');
  res.end(compact());
}

/** Envía un JSON con la posdata (y en grande si lo abre una persona en el navegador) */
export function sendJsonWithPosdata(req: IncomingMessage, res: ServerResponse, statusCode: number, data: unknown): void {
  const body = withPosdata(data);
  finish(req, res, statusCode, () => JSON.stringify(body), () => JSON.stringify(body, null, 2));
}

/** Igual, para un archivo JSON que se manda tal cual */
export function sendJsonTextWithPosdata(req: IncomingMessage, res: ServerResponse, statusCode: number, json: string): void {
  finish(req, res, statusCode, () => json, () => {
    try {
      return JSON.stringify(JSON.parse(json), null, 2);
    } catch {
      return json;
    }
  });
}
