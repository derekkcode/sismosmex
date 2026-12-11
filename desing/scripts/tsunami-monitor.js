/*
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
 * █                                                        █
 * █  les gustan mis endpoints?... o porque los ven tanto,  █    ▄██▄██▄
 * █  bastaa me chiveo mil jeje uwu #descubierto #chasepa   █    ▀█████▀
 * █                                                     ▼  █      ▀█▀
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 */
/**
 * Muestra y anuncia las alertas de tsunami que difunde el servidor.
 */
import { t, getLanguage } from './i18n.js';
import { areaName, coastLegendHtml, tsunamiPanelHtml, tsunamiRank } from './tsunami-panel.js';

const REFRESH_MS = 20000; // las horas de llegada van quedando atrás
const ALARM_MS = 15500; // duración de tsunami.mp3: el narrador habla al terminar
const MAX_SPOKEN_AREAS = 4;

export class TsunamiMonitor {
  /** `onShow` abre la pestaña de tsunamis y `onEnd` la cierra cuando ya no hay alertas */
  constructor(engine, { onShow, onEnd }) {
    this.engine = engine;
    this.onShow = onShow;
    this.onEnd = onEnd;
    this.state = { alerts: [], sources: [] };
    this.announced = new Map(); // alerta -> mayor nivel ya anunciado
    this.alarmTimer = null;
    setInterval(() => this.render(), REFRESH_MS);
  }

  get isActive() {
    return this.state.alerts.length > 0;
  }

  update(state) {
    if (!state) return;
    const ended = this.state.alerts.filter((old) => !state.alerts.some((alert) => alert.id === old.id));
    this.state = state;
    this.engine.setTsunamiAlerts(state.alerts);
    this.render();

    const raised = state.alerts.filter((alert) => tsunamiRank(alert.level) > (this.announced.get(alert.id) ?? 0));
    for (const alert of raised) this.announced.set(alert.id, tsunamiRank(alert.level));
    if (raised.length > 0) this.announce(raised.find((alert) => alert.affectsMexico) ?? raised[0]);
    else if (ended.length > 0) this.announceEnd(ended);
  }

  /** Sin conexión con el servidor no se sabe nada de los centros oficiales */
  loseSources() {
    this.state = { ...this.state, sources: [] };
    this.render();
  }

  announce(alert) {
    const audio = this.engine.audioManager;
    this.onShow();
    this.engine.showTsunamiCoasts();
    if (!alert.affectsMexico) {
      audio.playPing();
      return;
    }
    audio.playTsunami();
    clearTimeout(this.alarmTimer);
    this.alarmTimer = setTimeout(() => audio.narrateTsunami(this.spokenAlert(alert), alert.id + alert.level), ALARM_MS);
  }

  announceEnd(ended) {
    const last = ended.find((alert) => alert.affectsMexico);
    if (last && !this.state.alerts.some((alert) => alert.affectsMexico)) {
      const audio = this.engine.audioManager;
      clearTimeout(this.alarmTimer);
      audio.stopTsunami();
      audio.narrateTsunami(t(last.drill ? 'narr.tsunami.drillEnd' : 'narr.tsunami.end'), `${last.id}:end`);
    }
    if (!this.isActive) this.onEnd();
  }

  spokenAlert(alert) {
    const mexican = alert.areas.filter((area) => area.country === 'MX').sort((a, b) => tsunamiRank(b.level) - tsunamiRank(a.level));
    const dangerous = mexican.filter((area) => area.level !== 'minor');
    const names = (dangerous.length > 0 ? dangerous : mexican).slice(0, MAX_SPOKEN_AREAS).map(areaName);
    const region = new Intl.ListFormat(getLanguage(), { type: 'conjunction' }).format(names);
    const phrase = names.length > 0 ? t('narr.tsunami.alert', { region }) : t('narr.tsunami.alertPlain');
    return alert.drill ? `${t('narr.tsunami.drill')} ${phrase}` : phrase;
  }

  render() {
    const html = tsunamiPanelHtml(this.state);
    for (const id of ['tsunamiScroll', 'mobileTsunamiScroll']) this.setHtml(id, html);
    this.setHtml('coastLegend', coastLegendHtml(this.state.alerts));
    for (const id of ['tsunamiBadgeDot', 'mobileTsunamiBadgeDot']) {
      const dot = document.getElementById(id);
      if (dot) dot.style.display = this.isActive ? 'block' : 'none';
    }
  }

  // Solo reescribe el contenido si cambió, para no perder el desplazamiento
  setHtml(id, html) {
    const el = document.getElementById(id);
    if (!el || el.lastHtml === html) return;
    el.lastHtml = html;
    el.innerHTML = html;
  }
}
