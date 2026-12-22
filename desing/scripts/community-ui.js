/*
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
 * █                                                        █
 * █  les gustan mis endpoints?... o porque los ven tanto,  █    ▄██▄██▄
 * █  bastaa me chiveo mil jeje uwu #descubierto #chasepa   █    ▀█████▀
 * █                                                     ▼  █      ▀█▀
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 */
/**
 * Ventana de la comunidad: invita al Discord y al WhatsApp oficiales. Lleva el estilo claro de las ventanas de la
 * página de presentación (sismosmex.com), no el del monitor.
 */
import { applyTranslations } from './i18n.js';
import { readFlag, writeFlag } from './flags.js';
import { pixelIconSvg } from './pixel-icons.js';

const HIDE_KEY = 'sismosmex_hide_community';

export const COMMUNITY_LINKS = {
  discord: { name: 'Discord', url: 'https://discord.gg/K9fvq6Cxaf' },
  whatsapp: { name: 'WhatsApp', url: 'https://chat.whatsapp.com/LASN5ByXNNu1cOEwqFkhfW' },
};

const lineIcon = (paths) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const PEOPLE_ICON = lineIcon('<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>');
const CLOSE_ICON = lineIcon('<path d="M18 6 6 18M6 6l12 12"/>');
const ARROW_ICON = lineIcon('<path d="M7 7h10v10M7 17 17 7"/>');

let popup = null;

/** true si la persona marcó "No volver a mostrar" */
export const isCommunityHidden = () => readFlag(HIDE_KEY);

const linkHtml = ([id, { name, url }]) => `
  <li class="community-link">
    <span class="community-icon">${pixelIconSvg(id)}</span>
    <span class="community-name"><b>${name}</b><small data-i18n="community.${id}Kind"></small></span>
    <a class="community-btn" href="${url}" target="_blank" rel="noopener noreferrer"><span data-i18n="community.${id}"></span>${ARROW_ICON}</a>
  </li>`;

export const communityHtml = () => `
  <div class="community-box">
    <header class="community-head">
      <span class="community-badge">${PEOPLE_ICON}</span>
      <div>
        <h2 id="communityTitle" data-i18n="community.title"></h2>
        <p>SismosMex · Dualghost-Projects</p>
      </div>
      <button type="button" class="community-close" data-close data-i18n-aria-label="common.close" data-i18n-title="common.close">${CLOSE_ICON}</button>
    </header>
    <p class="community-text" data-i18n="community.text"></p>
    <ul class="community-links">${Object.entries(COMMUNITY_LINKS).map(linkHtml).join('')}</ul>
    <footer class="community-foot">
      <label class="community-hide"><input type="checkbox"><span data-i18n="community.hide"></span></label>
      <button type="button" class="community-done" data-close data-i18n="common.close"></button>
    </footer>
  </div>`;

/** `onClose` se llama cuando la cierra la persona, no cuando la quita un sismo */
export function openCommunity({ onClose } = {}) {
  if (popup || typeof HTMLDialogElement !== 'function') return;
  popup = document.createElement('dialog');
  popup.className = 'community-window';
  popup.tabIndex = -1;
  popup.setAttribute('aria-labelledby', 'communityTitle');
  popup.innerHTML = communityHtml();

  const hide = popup.querySelector('.community-hide input');
  hide.checked = isCommunityHidden();
  hide.addEventListener('change', () => writeFlag(HIDE_KEY, hide.checked));
  popup.addEventListener('click', (e) => {
    // El recuadro cubre toda la ventana: un clic en ella misma es un clic afuera
    if (e.target === popup || e.target.closest('[data-close]')) popup.close();
  });
  popup.addEventListener('close', () => {
    const interrupted = popup.returnValue === 'interrupted';
    popup.remove();
    popup = null;
    if (!interrupted) onClose?.();
  });

  document.body.append(popup);
  applyTranslations(popup);
  popup.showModal();
  popup.focus(); // si no, el navegador deja marcado el botón de cerrar
}

/** La quita sin contarla como cerrada por la persona */
export function closeCommunity() {
  popup?.close('interrupted');
}
