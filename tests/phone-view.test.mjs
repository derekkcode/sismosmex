import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

globalThis.window = { localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, dispatchEvent() {} };
globalThis.localStorage = window.localStorage;
globalThis.document = { documentElement: {}, querySelectorAll: () => [] };
globalThis.CustomEvent ??= class {};

const { setLanguage, t } = await import('../desing/scripts/i18n.js');
const { PHONE_QUERY } = await import('../desing/scripts/display-settings.js');

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const html = read('index.html');

test('scripts and styles change to the phone view at the same width', () => {
  assert.ok(read('desing/styles/mobile.css').includes(`@media not all and ${PHONE_QUERY} {`));
  const width = Number(PHONE_QUERY.match(/\d+/)[0]);
  for (const name of ['mobile.css', 'guide.css']) {
    const css = read(`desing/styles/${name}`);
    assert.ok(css.includes(`@media ${PHONE_QUERY} {`), name);
    for (const [query, limit, px] of css.matchAll(/\((max|min)-width: (\d+)px\)/g)) {
      assert.equal(Number(px), limit === 'max' ? width : width + 1, `${name}: ${query}`);
    }
  }
});

test('the phone and the computer share the same elements: no id is repeated', () => {
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), []);
});

test('each tab of the phone has its icon and its name in the three languages', () => {
  for (const id of ['btnLive', 'btnActivity', 'btnTsunami', 'btnSettings']) {
    const button = html.match(new RegExp(`<button[^>]* id="${id}"[\\s\\S]*?</button>`))[0];
    assert.match(button, /<svg /, id);
    const key = button.match(/class="phone-only" data-i18n="([^"]+)"/)[1];
    for (const lang of ['es', 'en', 'ja']) {
      setLanguage(lang);
      assert.notEqual(t(key), key, `${lang}: ${key}`);
    }
  }
});

test('every text of the page exists in the three languages', () => {
  const keys = new Set([...html.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)].map((match) => match[1]));
  for (const lang of ['es', 'en', 'ja']) {
    setLanguage(lang);
    for (const key of keys) assert.notEqual(t(key), key, `${lang}: ${key}`);
  }
});
