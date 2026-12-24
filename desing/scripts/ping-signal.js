/*
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
 * █                                                        █
 * █  les gustan mis endpoints?... o porque los ven tanto,  █    ▄██▄██▄
 * █  bastaa me chiveo mil jeje uwu #descubierto #chasepa   █    ▀█████▀
 * █                                                     ▼  █      ▀█▀
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 */
/**
 * SEÑAL DE CONEXIÓN
 *
 * Tres rayitas con el ping: lo que tarda una consulta en ir al servidor y volver. Es la consulta de versión que el
 * monitor ya hace cada 4 s, así que no gasta datos de más.
 */

/** La consulta con la que se mide */
export const PING_URL = '/api/server/version';

// Desde México el ping normal es de unos 150 ms
const GOOD_MS = 300;
const FAIR_MS = 800;

const SAMPLES = 3;
const SILENCE_MS = 9000; // dos consultas seguidas sin respuesta

let current = null;

/** El ping de ahora (ms), o null si todavía no se mide o el servidor dejó de contestar */
export const currentPing = () => current;

/** Rayitas encendidas con ese ping: 3 bueno, 2 regular, 1 lento y 0 si el servidor no contesta (null) */
export function signalBars(pingMs) {
  if (pingMs === null) return 0;
  if (pingMs <= GOOD_MS) return 3;
  return pingMs <= FAIR_MS ? 2 : 1;
}

/**
 * Avisa el ping (ms) con cada respuesta del servidor, y `null` cuando deja de contestar. Es el mejor de las últimas tres:
 * una respuesta lenta pudo competir con otra descarga (como las del inicio de la página), así que cuenta cuando son tres
 * seguidas.
 *
 * El tiempo lo toma el navegador: medido desde la página, un teléfono ocupado en dibujar parecería una conexión lenta
 */
export function watchPing(onPing) {
  let samples = [];
  let silence = null;
  const report = (ms) => {
    current = ms;
    onPing(ms);
  };

  new PerformanceObserver((list) => {
    for (const { name, requestStart, responseStart } of list.getEntries()) {
      if (!name.endsWith(PING_URL) || responseStart === 0) continue; // 0: la consulta falló
      samples = [...samples, responseStart - requestStart].slice(-SAMPLES);
      clearTimeout(silence);
      silence = setTimeout(() => {
        samples = [];
        report(null);
      }, SILENCE_MS);
      const best = Math.min(...samples);
      if (best <= GOOD_MS || samples.length === SAMPLES) report(best);
    }
  }).observe({ entryTypes: ['resource'] });
}
