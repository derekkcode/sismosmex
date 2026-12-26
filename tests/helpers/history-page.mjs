import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Lo que usa el historial de la página, sin navegador: la lista (una tarjeta por renglón escrito) y las tarjetas de muestra
export const list = {
  hidden: true,
  fades: 0,
  items: [],
  html: '',
  set innerHTML(html) {
    this.html = html;
    this.items = [...html.matchAll(/<div class="history-card-item( selected)?" data-eq-id="([^"]*)"/g)].map(([, selected, id]) => ({
      id,
      selected: Boolean(selected),
      getAttribute: () => id,
      addEventListener(_type, listener) { this.click = listener; },
      classList: { toggle(_name, on) { list.items.find((item) => item.id === id).selected = on; } },
    }));
  },
  querySelectorAll() { return this.items; },
  animate() { this.fades++; },
};
export const loadingCards = { hidden: false };
export const cursor = { matches: true };
export const stored = new Map();

globalThis.document = {
  documentElement: {},
  getElementById: (id) => ({ historyList: list, historyLoading: loadingCards })[id] ?? null,
  querySelectorAll: () => [],
};
globalThis.window = { matchMedia: (query) => (query === '(hover: hover)' ? cursor : { matches: false }), dispatchEvent() {} };
globalThis.localStorage = { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: (key) => stored.delete(key) };
globalThis.CustomEvent ??= class {};

const scripts = path.resolve('desing', 'scripts');
export const scriptsUrl = pathToFileURL(scripts + path.sep).href;
export const source = fs.readFileSync(path.join(scripts, 'seedlink-ui.js'), 'utf8');
export const { SeedLinkUIManager } = await import(
  `data:text/javascript;base64,${Buffer.from(source.replaceAll("from './", `from '${scriptsUrl}`)).toString('base64')}`
);

export const quake = (id, hour, more = {}) => ({
  id, time: `2026-12-25T${hour}:00:00Z`, latitude: 15, longitude: -93, magnitude: 4.2, depth: 20, maxIntensity: 3, location: 'Chiapas', status: 'CONFIRMED', ...more,
});

/** El monitor recién abierto, con el historial todavía por llegar. `camera` anota a dónde va el mapa */
export function createManager() {
  const camera = [];
  const state = { activeEvents: [], lastSavedEvent: null };
  Object.assign(list, { hidden: true, fades: 0, html: '', items: [] });
  loadingCards.hidden = false;
  cursor.matches = true;
  stored.clear();
  return Object.assign(Object.create(SeedLinkUIManager.prototype), {
    camera,
    earthquakes: [],
    pickedQuakeId: null,
    historyRequestSequence: 0,
    historyEndpoint: null,
    historyStatus: 'loading',
    historyLoads: 0,
    historyShown: 0,
    engine: {
      state,
      clearActiveEvent() { state.activeEvents = []; },
      setLastSavedEvent(ev) { state.lastSavedEvent = ev; },
      focusOnCoordinates: () => camera.push('sismo'),
      focusInternational: () => camera.push('mundo'),
      returnToDefaultView: () => camera.push('general'),
      frameActiveEvents: () => state.activeEvents.length > 0 && Boolean(camera.push('en curso')),
    },
  });
}

export const click = (id) => list.items.find((item) => item.id === id).click();
export const shownIds = () => list.items.map((item) => item.id);
export const pickedIds = () => list.items.filter((item) => item.selected).map((item) => item.id);
