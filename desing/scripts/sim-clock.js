/*
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
 * █                                                        █
 * █  les gustan mis endpoints?... o porque los ven tanto,  █    ▄██▄██▄
 * █  bastaa me chiveo mil jeje uwu #descubierto #chasepa   █    ▀█████▀
 * █                                                     ▼  █      ▀█▀
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 */
/**
 * RELOJ DEL MONITOR
 *
 * Normalmente es la hora real. Durante una simulación marca la hora simulada (con fecha pasada, la de ese día) y lo
 * usa todo lo que mide el tiempo de un sismo: el reloj superior, la propagación de las ondas y el visor Swarm.
 */

let offsetMs = 0;
let current = null;

/** Hora del monitor (ms) */
export function monitorNow() {
  return Date.now() + offsetMs;
}

/**
 * Pone el reloj en la hora de una simulación.
 * @param simulation la simulación que difundió el servidor
 * @param virtualNowMs hora simulada en el momento en que llegó el mensaje
 */
export function setSimulationClock(simulation, virtualNowMs) {
  current = simulation;
  offsetMs = virtualNowMs - Date.now();
}

export function clearSimulationClock() {
  current = null;
  offsetMs = 0;
}

/** La simulación en curso, o null */
export function activeSimulation() {
  return current;
}
