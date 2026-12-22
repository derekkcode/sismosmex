/*
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
 * █                                                        █
 * █  les gustan mis endpoints?... o porque los ven tanto,  █    ▄██▄██▄
 * █  bastaa me chiveo mil jeje uwu #descubierto #chasepa   █    ▀█████▀
 * █                                                     ▼  █      ▀█▀
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 */
/**
 * Guía "Cómo usar el monitor": una ventana con una copia de cada parte del monitor y líneas punteadas que llevan de
 * cada cosa a su explicación. En el teléfono, en lugar de líneas van números.
 */
import { t, applyTranslations } from './i18n.js';
import { PHONE_QUERY } from './display-settings.js';
import { readFlag, writeFlag } from './flags.js';
import { GUIDE_PAGES } from './guide-pages.js';
import { escapeHtml } from './quake-panel.js';

const SEEN_KEY = 'sismosmex_guide_seen';
const TOOLBAR_BUTTONS = ['btnLive', 'btnActivity', 'btnTsunami', 'btnSettings'];
const COPY_MARGIN = 14; // px que se ven debajo de lo último que se explica
const PHOTOS = [new URL('../images/guia-mapa.webp', import.meta.url), new URL('../images/fondo-mapa.webp', import.meta.url)];

let dialog = null;
let loadedPhotos = null;
let pageIndex = 0;
let resizeObserver = null;

/** true si la persona ya la abrió y la cerró */
export const isGuideSeen = () => readFlag(SEEN_KEY);

/** Pide las fotos desde antes y las conserva, para que la guía no salga con huecos si la conexión es lenta */
export function preloadGuide() {
  loadedPhotos ??= PHOTOS.map(({ href }) => Object.assign(new Image(), { src: href }));
}

const toolbarIcon = (id) => document.querySelector(`#${id} svg`)?.outerHTML ?? '';

const WINDOW_HTML = `
  <div class="guide-box"></div>
  <header class="guide-head">
    <h2 id="guideTitle" data-i18n="guide.title"></h2>
    <button type="button" class="guide-close" data-i18n-aria-label="common.close" data-i18n-title="common.close">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4l16 16M20 4L4 20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>
    </button>
  </header>
  <div class="guide-stage"></div>
  <footer class="guide-foot">
    <button type="button" class="guide-prev" data-i18n="guide.prev"></button>
    <span class="guide-next-base"><button type="button" class="guide-next"></button></span>
    <span class="guide-count" aria-live="polite"></span>
  </footer>`;

/** Cada explicación que señala algo lleva su número, que solo se ve en el teléfono */
function groupsHtml(groups) {
  let number = 0;
  const itemHtml = ({ text, at, only }) => `
    <li class="guide-item${only ? ` ${only}-only` : ''}"${at ? ` data-at="${escapeHtml(at)}"` : ''}>
      ${at ? `<b class="guide-number">${++number}</b>` : ''}<span>${escapeHtml(t(text))}</span>
    </li>`;
  return groups.map(({ title, items }) => `
    <li class="guide-group">
      <p>${escapeHtml(t(title))}</p>
      ${items ? `<ul>${items.map(itemHtml).join('')}</ul>` : ''}
    </li>`).join('');
}

function toolbarHtml(active) {
  const dots = { btnActivity: '<i class="activity-badge-dot"></i>', btnTsunami: '<i class="tsunami-badge-dot"></i>' };
  return `<div class="guide-toolbar">${TOOLBAR_BUTTONS.map((id) => `
    <span class="vert-icon-btn${id === active ? ' active' : ''}">${toolbarIcon(id)}${id === active ? dots[id] ?? '' : ''}</span>`).join('')}</div>`;
}

function render() {
  const page = GUIDE_PAGES[pageIndex];
  const stage = dialog.querySelector('.guide-stage');
  const names = page.phoneName
    ? `<span class="desktop-only">${t(page.name)}</span><span class="phone-only">${t(page.phoneName)}</span>`
    : `<span>${t(page.name)}</span>`;
  stage.dataset.page = page.id;
  stage.innerHTML = `
    <div class="guide-backdrop" aria-hidden="true"></div>
    <div class="guide-intro">
      <h3>${page.icon ?? toolbarIcon(page.button)}${names}</h3>
      <p>${escapeHtml(t(`guide.${page.id}.lead`))}</p>
    </div>
    <div class="guide-preview" aria-hidden="true" inert>
      <div class="guide-frame"><div class="guide-copy"></div></div>
      ${page.button ? toolbarHtml(page.button) : ''}
      <span class="guide-sample">${t('guide.sample')}</span>
      <div class="guide-marks"></div>
    </div>
    <ul class="guide-list">${groupsHtml(page.groups)}</ul>
    <svg class="guide-lines" aria-hidden="true"></svg>`;

  const copy = stage.querySelector('.guide-copy');
  const content = page.copy();
  if (typeof content === 'string') copy.innerHTML = content;
  else copy.append(...content);
  stage.scrollTop = 0;
  stage.querySelector('.guide-list').addEventListener('scroll', drawMarks, { passive: true });

  dialog.querySelector('.guide-prev').disabled = pageIndex === 0;
  dialog.querySelector('.guide-next').textContent = t(pageIndex === GUIDE_PAGES.length - 1 ? 'guide.done' : 'guide.next');
  dialog.querySelector('.guide-count').textContent = `${pageIndex + 1} / ${GUIDE_PAGES.length}`;
  layout();
}

/** Las explicaciones que señalan algo, con el elemento de la copia al que apuntan */
function pointers() {
  const copy = dialog.querySelector('.guide-copy');
  return [...dialog.querySelectorAll('.guide-item[data-at]')]
    .map((item) => ({ item, target: copy.querySelector(item.dataset.at) }))
    .filter(({ target }) => target);
}

/** Da a la copia el tamaño con el que se alcanza a ver todo lo que se explica */
function layout() {
  if (!dialog?.open) return; // al cerrarse ya no hay nada que medir
  const page = GUIDE_PAGES[pageIndex];
  const phone = window.matchMedia(PHONE_QUERY).matches;
  const stage = dialog.querySelector('.guide-stage');
  const preview = dialog.querySelector('.guide-preview');
  const frame = dialog.querySelector('.guide-frame');
  const copy = dialog.querySelector('.guide-copy');

  copy.style.transform = 'none';
  copy.style.minHeight = '';
  const box = copy.getBoundingClientRect();
  const zoom = box.width / copy.offsetWidth; // el tamaño de la interfaz elegido en Ajustes
  const lowest = Math.max(...pointers().map(({ target }) => target.getBoundingClientRect().bottom));
  const height = page.whole ? copy.offsetHeight : (lowest - box.top) / zoom + COPY_MARGIN;

  const maxWidth = phone ? stage.clientWidth * 0.84 : stage.clientWidth * (page.id === 'map' ? 0.47 : 0.34);
  const maxHeight = phone ? dialog.clientHeight * 0.47 : stage.clientHeight;
  const scale = Math.min(maxWidth / copy.offsetWidth, maxHeight / height);
  // En la computadora el panel llega hasta abajo, como el real
  const shown = phone || page.whole ? height * scale : maxHeight;

  copy.style.transform = `scale(${scale})`;
  copy.style.minHeight = `${shown / scale}px`;
  preview.style.setProperty('--copy-scale', scale);
  frame.style.width = `${copy.offsetWidth * scale}px`;
  frame.style.height = `${shown}px`;
  if (!phone) fitText();
  drawMarks();
}

/** Achica la letra de la explicación hasta que quepa; si queda muy chica, mejor se desplaza */
function fitText() {
  const list = dialog.querySelector('.guide-list');
  list.style.fontSize = '';
  const normal = parseFloat(getComputedStyle(list).fontSize);
  for (let size = normal; size > normal * 0.75 && list.scrollHeight > list.clientHeight + 1; size -= 0.5) {
    list.style.fontSize = `${size}px`;
  }
}

/** Líneas punteadas (computadora) y números (teléfono) de cada cosa a su explicación */
function drawMarks() {
  if (!dialog?.open) return;
  const phone = window.matchMedia(PHONE_QUERY).matches;
  const stage = dialog.querySelector('.guide-stage').getBoundingClientRect();
  const frame = dialog.querySelector('.guide-frame').getBoundingClientRect();
  const list = dialog.querySelector('.guide-list').getBoundingClientRect();
  const lines = [];
  const marks = [];
  for (const { item, target } of pointers()) {
    const rect = target.getBoundingClientRect();
    const right = Math.min(rect.right, frame.right);
    const isTitle = target.classList.contains('panel-card-head');
    let from = { x: right - rect.height * (phone && isTitle ? 0.7 : 0.12), y: rect.top + rect.height / 2 };
    if (phone && !isTitle) from = { x: right - 1, y: rect.top + 2 }; // en la esquina, para que el número no tape el texto
    if (target.classList.contains('guide-spot')) from = { x: rect.left, y: rect.top };
    const text = item.querySelector('span').getClientRects()[0]; // su primer renglón
    const to = { x: text.left, y: text.top + text.height / 2 };
    const isVisible = to.y > list.top && to.y < list.bottom && from.y < frame.bottom;
    if (isVisible) lines.push(`<line x1="${from.x - stage.left}" y1="${from.y - stage.top}" x2="${to.x - stage.left - 9}" y2="${to.y - stage.top}"/>`);
    const left = ((from.x - frame.left) / frame.width) * 100;
    const top = ((from.y - frame.top) / frame.height) * 100;
    marks.push(`<b class="guide-number" style="left: ${left}%; top: ${top}%;">${item.querySelector('.guide-number').textContent}</b>`);
  }
  const svg = dialog.querySelector('.guide-lines');
  svg.setAttribute('viewBox', `0 0 ${stage.width} ${stage.height}`);
  svg.innerHTML = lines.join('');
  dialog.querySelector('.guide-marks').innerHTML = marks.join('');
}

function turnPage(step) {
  const next = pageIndex + step;
  if (next >= GUIDE_PAGES.length) {
    dialog.close();
    return;
  }
  if (next < 0) return;
  pageIndex = next;
  render();
}

export function openGuide() {
  if (dialog || typeof HTMLDialogElement !== 'function') return;
  preloadGuide();
  pageIndex = 0;
  dialog = document.createElement('dialog');
  dialog.className = 'guide-window';
  dialog.tabIndex = -1;
  dialog.setAttribute('aria-labelledby', 'guideTitle');
  dialog.innerHTML = WINDOW_HTML;

  dialog.querySelector('.guide-close').addEventListener('click', () => dialog.close());
  dialog.querySelector('.guide-prev').addEventListener('click', () => turnPage(-1));
  dialog.querySelector('.guide-next').addEventListener('click', () => turnPage(1));
  dialog.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight' && pageIndex < GUIDE_PAGES.length - 1) turnPage(1);
    if (e.key === 'ArrowLeft') turnPage(-1);
  });
  dialog.addEventListener('close', () => {
    if (dialog.returnValue !== 'interrupted') writeFlag(SEEN_KEY, true);
    resizeObserver.disconnect();
    window.removeEventListener('sismosmex:languagechange', render);
    dialog.remove();
    dialog = null;
  });
  window.addEventListener('sismosmex:languagechange', render);

  document.body.append(dialog);
  applyTranslations(dialog);
  dialog.showModal();
  dialog.focus(); // si no, el navegador deja marcado el botón de cerrar
  render();
  resizeObserver = new ResizeObserver(layout);
  resizeObserver.observe(dialog);
  document.fonts?.ready.then(layout);
}

/** La quita sin contarla como vista: la próxima vez vuelve a aparecer */
export function closeGuide() {
  dialog?.close('interrupted');
}
