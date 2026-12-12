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
// tsunami.mp3 dura 15.2 s y jp-tsunami.mp3 3.5 s: límites por si el navegador no avisa que terminaron
const ALARM_MS = 17000;
const JP_TSUNAMI_MS = 6000;
const MAX_SPOKEN_AREAS = 4;

export class TsunamiMonitor {
  /** `onShow` abre la pestaña de tsunamis y `onEnd` la cierra cuando ya no hay alertas */
  constructor(engine, { onShow, onEnd }) {
    this.engine = engine;
    this.onShow = onShow;
    this.onEnd = onEnd;
    this.state = { alerts: [], sources: [] };
    this.announced = new Map(); // alerta -> mayor nivel ya anunciado
    this.announcements = 0; // un aviso más nuevo (o el fin de la alerta) cancela lo pendiente del anterior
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
    const mexican = (alert) => alert.areas?.some((area) => area.country === 'MX');
    if (raised.length > 0) this.announce(raised.find((alert) => alert.affectsMexico) ?? raised.find(mexican) ?? raised[0]);
    else if (ended.length > 0) this.announceEnd(ended);
  }

  /** Sin conexión con el servidor no se sabe nada de los centros oficiales */
  loseSources() {
    this.state = { ...this.state, sources: [] };
    this.render();
  }

  /**
   * Alerta para México (o leves variaciones del nivel del mar en sus costas): tsunami.mp3 y, cuando termina, el
   * narrador. En japonés, entre los dos suena jp-tsunami.mp3. Cada uno empieza al terminar el anterior. Una alerta que
   * no toca a México solo da un tono
   */
  announce(alert) {
    const audio = this.engine.audioManager;
    this.onShow();
    this.engine.showTsunamiCoasts();
    const turn = ++this.announcements;
    const mexican = alert.areas.filter((area) => area.country === 'MX');
    const slight = mexican.length > 0 && mexican.every((area) => area.level === 'minor');
    if (!slight && !alert.affectsMexico) {
      audio.playPing();
      return;
    }
    const current = () => turn === this.announcements;
    // La frase se arma al hablar, en el idioma que tenga el monitor en ese momento
    const narrate = () => {
      if (!current()) return;
      audio.narrateTsunami(slight ? this.spokenSlightAlert(alert, mexican) : this.spokenAlert(alert), alert.id + alert.level);
    };
    audio.playThen('tsunami', () => {
      if (!current()) return;
      if (getLanguage() === 'ja') audio.playThen('jp_tsunami', narrate, JP_TSUNAMI_MS);
      else narrate();
    }, ALARM_MS);
  }

  announceEnd(ended) {
    const last = ended.find((alert) => alert.affectsMexico);
    if (last && !this.state.alerts.some((alert) => alert.affectsMexico)) {
      const audio = this.engine.audioManager;
      this.announcements++;
      audio.stopTsunami();
      audio.narrateTsunami(t(last.drill ? 'narr.tsunami.drillEnd' : 'narr.tsunami.end'), `${last.id}:end`);
    }
    if (!this.isActive) this.onEnd();
  }

  /**
   * Como en la televisión japonesa: "Se ha emitido una alerta de tsunami mayor. Se ha emitido una alerta de tsunami
   * mayor para las siguientes regiones. Evacúen de inmediato. Chiapas, altura prevista: más de tres metros. ..."
   */
  spokenAlert(alert) {
    const mexican = alert.areas.filter((area) => area.country === 'MX').sort((a, b) => tsunamiRank(b.level) - tsunamiRank(a.level));
    const dangerous = mexican.filter((area) => area.level !== 'minor');
    const areas = (dangerous.length > 0 ? dangerous : mexican).slice(0, MAX_SPOKEN_AREAS);
    // La alerta "por confirmar" se anuncia como alerta de tsunami
    const kind = (level) => (level === 'major' || level === 'advisory' ? level : 'warning');
    const top = kind(areas[0]?.level ?? alert.level);
    const heights = areas.map((area) => t('narr.tsunami.area', { area: areaName(area), height: t(`narr.tsunami.height.${area.level}`) }));
    const phrase = areas.length > 0
      ? [t(`narr.tsunami.issued.${top}`), t(`narr.tsunami.regions.${top}`), ...heights].join(getLanguage() === 'ja' ? '' : ' ')
      : t('narr.tsunami.alertPlain');
    return alert.drill ? `${t('narr.tsunami.drill')} ${phrase}` : phrase;
  }

  /** Aviso por leves variaciones del nivel del mar en las costas de México que lo esperan */
  spokenSlightAlert(alert, mexican) {
    const names = mexican.slice(0, MAX_SPOKEN_AREAS).map(areaName);
    const region = new Intl.ListFormat(getLanguage(), { type: 'conjunction' }).format(names);
    const phrase = t('narr.tsunami.minor', { region });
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
