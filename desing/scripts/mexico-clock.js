/*
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
 * █                                                        █
 * █  les gustan mis endpoints?... o porque los ven tanto,  █    ▄██▄██▄
 * █  bastaa me chiveo mil jeje uwu #descubierto #chasepa   █    ▀█████▀
 * █                                                     ▼  █      ▀█▀
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 */
/**
 * RELOJ DE ARRIBA
 *
 * Da la hora exacta del centro de México. La toma del servidor, porque el reloj de cada computadora o teléfono puede ir
 * adelantado, atrasado o con la hora de otro lugar. En una simulación da la hora simulada.
 */
import { currentPing } from './ping-signal.js';
import { activeSimulation, monitorNow } from './sim-clock.js';

const SAMPLES = 6; // los latidos del servidor del último minuto

let offsets = []; // hora del servidor menos la de este equipo, según cada mensaje

/** Pone en hora el reloj con la hora que trae un mensaje del servidor */
export function syncClock(serverTime) {
  if (Number.isFinite(serverTime)) offsets = [...offsets, serverTime - Date.now()].slice(-SAMPLES);
}

/** La hora que marca el reloj (ms) */
export function clockNow() {
  if (activeSimulation()) return monitorNow();
  if (offsets.length === 0) return Date.now(); // todavía no llega la del servidor
  // El mensaje que menos tardó es el que mejor da la hora, y aun ese hizo medio ping de camino
  return Date.now() + Math.max(...offsets) + (currentPing() ?? 0) / 2;
}

const MEXICO_TIME = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Mexico_City',
  hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

/** 2026/12/24 17:04:22, en la hora del centro de México */
export function mexicoTime(ms) {
  const part = Object.fromEntries(MEXICO_TIME.formatToParts(ms).map(({ type, value }) => [type, value]));
  return `${part.year}/${part.month}/${part.day} ${part.hour}:${part.minute}:${part.second}`;
}
