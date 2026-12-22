import test from 'node:test';
import assert from 'node:assert/strict';

const stores = { localStorage: new Map(), sessionStorage: new Map() };
const storage = (name) => ({
  getItem: (key) => stores[name].get(key) ?? null,
  setItem: (key, value) => stores[name].set(key, value),
  removeItem: (key) => stores[name].delete(key),
});
let reloads = 0;
globalThis.window = { localStorage: storage('localStorage'), sessionStorage: storage('sessionStorage'), location: { reload: () => reloads++ }, dispatchEvent() {} };
globalThis.localStorage = window.localStorage;
globalThis.document = { documentElement: {}, querySelectorAll: () => [] };
globalThis.Image = class {};
globalThis.HTMLDialogElement = class {};
globalThis.CustomEvent ??= class {};

const { setLanguage, t } = await import('../desing/scripts/i18n.js');
const { GUIDE_PAGES } = await import('../desing/scripts/guide-pages.js');
const { PIXEL_ICONS, pixelIconSvg } = await import('../desing/scripts/pixel-icons.js');
const { COMMUNITY_LINKS, communityHtml } = await import('../desing/scripts/community-ui.js');
const { reloadForUpdate, startWelcome } = await import('../desing/scripts/welcome.js');

const items = GUIDE_PAGES.flatMap((page) => page.groups.flatMap((group) => group.items ?? []));

test('every text of the guide and the community window exists in the three languages', () => {
  const keys = new Set([
    ...GUIDE_PAGES.flatMap((page) => [page.name, page.phoneName, `guide.${page.id}.lead`, ...page.groups.map((group) => group.title)]).filter(Boolean),
    ...items.map((item) => item.text),
    ...[...communityHtml().matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)].map((match) => match[1]),
    'guide.title', 'guide.next', 'guide.prev', 'guide.done', 'guide.sample', 'settings.help', 'settings.openGuide', 'settings.openCommunity',
  ]);
  const inLanguage = (lang) => {
    setLanguage(lang);
    return Object.fromEntries([...keys].map((key) => [key, t(key)]));
  };
  const [es, en, ja] = ['es', 'en', 'ja'].map(inLanguage);
  setLanguage('es');
  for (const key of keys) {
    assert.notEqual(es[key], key, `falta ${key}`);
    if (!/^(guide|community|settings)\./.test(key)) continue; // nombres que ya usaba el monitor
    assert.notEqual(en[key], es[key], `${key} sin traducir al inglés`);
    assert.match(ja[key], /[\u3040-\u30ff\u4e00-\u9fff]/, `${key} sin traducir al japonés`);
  }
});

test('the guide points only at parts that exist in its copy of the monitor', () => {
  for (const page of GUIDE_PAGES.filter(({ id }) => ['info', 'activity', 'map', 'tsunami'].includes(id))) {
    const html = page.copy();
    const targets = page.groups.flatMap((group) => group.items ?? []).filter((item) => item.at);
    assert.ok(targets.length > 0, page.id);
    for (const { at } of targets) {
      const spot = at.match(/^\[data-spot="(.+)"\]$/)?.[1];
      const found = spot ? html.includes(`data-spot="${spot}"`) : new RegExp(`class="(?:[^"]* )?${at.slice(1)}[ "]`).test(html);
      assert.ok(found, `${page.id}: ${at}`);
    }
  }
});

test('the sample tsunami says it is a drill, so nobody takes it for a real alert', () => {
  const html = GUIDE_PAGES.find(({ id }) => id === 'tsunami').copy();
  assert.ok(html.includes(t('tsunami.drill')));
});

test('the pixel art icons are complete grids and every letter has a color', () => {
  assert.deepEqual(Object.keys(PIXEL_ICONS).sort(), Object.keys(COMMUNITY_LINKS).sort());
  for (const [name, { rows, colors }] of Object.entries(PIXEL_ICONS)) {
    for (const row of rows) {
      assert.equal(row.length, rows[0].length, name);
      for (const letter of row) assert.ok(letter === '.' || colors[letter], `${name}: ${letter}`);
    }
    assert.match(pixelIconSvg(name), /^<svg [^>]*shape-rendering="crispEdges"/);
  }
});

test('the community window has only the two official links and they open in another tab', () => {
  const links = [...communityHtml().matchAll(/<a [^>]*>/g)].map(([tag]) => tag);
  assert.deepEqual(links.map((tag) => tag.match(/href="([^"]+)"/)[1]), [
    'https://discord.gg/K9fvq6Cxaf',
    'https://chat.whatsapp.com/LASN5ByXNNu1cOEwqFkhfW',
  ]);
  for (const tag of links) assert.match(tag, /target="_blank" rel="noopener noreferrer"/);
});

test('what opens with the monitor: community always, guide once, nothing after an automatic reload', () => {
  // Crear la ventana lanza un error con el nombre de quien la abre: basta para saber cuál sale
  document.createElement = () => { throw new Error('ventana'); };
  const opened = () => {
    try {
      startWelcome();
      return null;
    } catch (error) {
      return error.stack.match(/(community|guide)-ui\.js/)[1];
    }
  };

  assert.equal(opened(), 'community');
  stores.localStorage.set('sismosmex_guide_seen', 'true');
  assert.equal(opened(), 'community');

  reloadForUpdate();
  assert.equal(reloads, 1);
  assert.equal(opened(), null);
  assert.equal(opened(), 'community');

  stores.localStorage.set('sismosmex_hide_community', 'true');
  assert.equal(opened(), null);
  stores.localStorage.delete('sismosmex_guide_seen');
  assert.equal(opened(), 'guide');
});

test('blocked browser storage does not break the start', () => {
  const blocked = { get localStorage() { throw new Error('bloqueado'); }, get sessionStorage() { throw new Error('bloqueado'); }, location: window.location };
  const original = globalThis.window;
  globalThis.window = blocked;
  document.createElement = () => { throw new Error('ventana'); };
  assert.throws(() => startWelcome(), /ventana/);
  assert.doesNotThrow(() => reloadForUpdate());
  globalThis.window = original;
});
