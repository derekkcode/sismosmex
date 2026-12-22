/*
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
 * █                                                        █
 * █  les gustan mis endpoints?... o porque los ven tanto,  █    ▄██▄██▄
 * █  bastaa me chiveo mil jeje uwu #descubierto #chasepa   █    ▀█████▀
 * █                                                     ▼  █      ▀█▀
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 */
/**
 * Lo que aparece al abrir el monitor: la ventana de la comunidad y, la primera vez, la guía de cómo usarlo.
 */
import { closeCommunity, isCommunityHidden, openCommunity } from './community-ui.js';
import { closeGuide, isGuideSeen, openGuide, preloadGuide } from './guide-ui.js';
import { readFlag, writeFlag } from './flags.js';

const AUTO_RELOAD_KEY = 'sismosmex_auto_reload';

/**
 * Recarga la página porque el servidor tiene una versión nueva. Nadie la pidió (puede ser una pantalla que se deja
 * encendida), así que al volver el monitor queda a la vista, sin la bienvenida encima
 */
export function reloadForUpdate() {
  writeFlag(AUTO_RELOAD_KEY, true, 'sessionStorage');
  window.location.reload();
}

export function startWelcome() {
  const reloadedItself = readFlag(AUTO_RELOAD_KEY, 'sessionStorage');
  writeFlag(AUTO_RELOAD_KEY, false, 'sessionStorage');
  if (reloadedItself) return;

  if (!isGuideSeen()) preloadGuide();
  const showGuideOnce = () => {
    if (!isGuideSeen()) openGuide();
  };
  if (isCommunityHidden()) showGuideOnce();
  else openCommunity({ onClose: showGuideOnce });
}

/** Un sismo o una alerta siempre van primero: quita lo que esté tapando el monitor */
export function closeWelcome() {
  closeCommunity();
  closeGuide();
}
