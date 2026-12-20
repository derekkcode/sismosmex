/*
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
 * █                                                        █
 * █  les gustan mis endpoints?... o porque los ven tanto,  █    ▄██▄██▄
 * █  bastaa me chiveo mil jeje uwu #descubierto #chasepa   █    ▀█████▀
 * █                                                     ▼  █      ▀█▀
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 */
/**
 * MENSAJES INFORMATIVOS BAJO EL RELOJ
 *
 * Un recuadro de color debajo del reloj: los que se publican con el comando info (consola o WhatsApp) y el aviso de
 * que se encontró una versión nueva antes de recargar la página. Cada mensaje tiene su clave; uno nuevo con la misma
 * clave reemplaza al anterior
 */

const DEFAULT_BACKGROUND = '#facc15';
const DEFAULT_FOREGROUND = '#111111';
const HEX = /^#[0-9a-f]{6}$/i;
const LEAVE_MS = 250;

const shown = new Map(); // clave → { box, id, timer }

function container() {
  if (typeof document === 'undefined') return null;
  let stack = document.getElementById('infoMessageStack');
  if (stack) return stack;
  const header = document.getElementById('topFloatingHeader');
  if (!header) return null;
  stack = document.createElement('div');
  stack.id = 'infoMessageStack';
  stack.className = 'info-message-stack';
  stack.setAttribute('role', 'status');
  stack.setAttribute('aria-live', 'polite');
  header.appendChild(stack);
  return stack;
}

/**
 * Muestra (o reemplaza) el mensaje de esa clave. Con `durationMs` se quita solo; `id` evita volver a animar el mismo
 * mensaje cuando llega otra vez (al reconectarse)
 */
export function showInfoMessage({ key = 'info', id = null, text, background, foreground, durationMs = 0 } = {}) {
  const stack = container();
  if (!stack || !text) return false;
  const current = shown.get(key);
  if (current && id && current.id === id) {
    clearTimeout(current.timer);
  } else {
    if (current) removeBox(current);
    const box = document.createElement('div');
    box.className = 'info-message';
    box.textContent = String(text); // texto tal cual: nunca como HTML
    box.style.background = HEX.test(background || '') ? background : DEFAULT_BACKGROUND;
    box.style.color = HEX.test(foreground || '') ? foreground : DEFAULT_FOREGROUND;
    stack.appendChild(box);
    shown.set(key, { box, id, timer: null });
  }
  const entry = shown.get(key);
  entry.timer = durationMs > 0 ? setTimeout(() => hideInfoMessage(key), durationMs) : null;
  return true;
}

export function hideInfoMessage(key = 'info') {
  const entry = shown.get(key);
  if (!entry) return;
  shown.delete(key);
  removeBox(entry);
}

export function infoMessageShown(key = 'info') {
  return shown.has(key);
}

function removeBox({ box, timer }) {
  clearTimeout(timer);
  box.classList.add('leaving');
  setTimeout(() => box.remove(), LEAVE_MS);
}
