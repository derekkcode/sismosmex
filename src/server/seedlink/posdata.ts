/**
 * Easter egg: posdata en todas las respuestas de la API.
 * En los objetos JSON va como campo "posdata"; en listas, audio y archivos va en el encabezado
 * X-Posdata para no romper a los clientes que esperan exactamente ese formato.
 */

import type { ServerResponse } from 'http';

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
