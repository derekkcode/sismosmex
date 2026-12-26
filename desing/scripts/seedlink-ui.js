/*
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
 * █                                                        █
 * █  les gustan mis endpoints?... o porque los ven tanto,  █    ▄██▄██▄
 * █  bastaa me chiveo mil jeje uwu #descubierto #chasepa   █    ▀█████▀
 * █                                                     ▼  █      ▀█▀
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 */
/**
 * GESTOR DE INTERFAZ SEEDLINK Y VISOR DE ESTACIONES EN TIEMPO REAL
 * Adquisición multi-servidor TCP (25 servidores, timeout 20s),
 * panel de estaciones sísmicas (Aceleración, Amplitud, Estado, Delay, PGA)
 * y visualizador de oscilogramas estilo USGS Swarm con STA/LTA.
 */

import { t, getLocale } from './i18n.js';
import { escapeHtml, historyItemHtml, panelTheme } from './quake-panel.js';
import { formatIntensity, getIntensityScale, getHistorySource, DISPLAY_SETTINGS_EVENT, PHONE_QUERY } from './display-settings.js';
import { stationPhases } from './swarm-phases.js';
import { clockTime, PHASE_COLORS, SwarmView, SWARM_WINDOW_SEC } from './swarm-view.js';
import { clearSimulationClock, monitorNow, setSimulationClock } from './sim-clock.js';
import { stationArrival, synthTrace } from './quake-scenario.js';
import { hideInfoMessage, showInfoMessage } from './info-messages.js';
import { reloadForUpdate } from './welcome.js';
import { PING_URL } from './ping-signal.js';
import { clockNow, syncClock } from './mexico-clock.js';

const phoneLayout = window.matchMedia(PHONE_QUERY);
// Con cursor, las tarjetas del historial traen su botón (quake-panel.css usa la misma condición)
const hasCursor = window.matchMedia('(hover: hover)');

// Colores de las cifras del visor Swarm, los mismos de las barras de magnitud
const SWARM_LEVEL_COLORS = { good: '#7ddc5c', warn: '#ffc928', bad: '#ff3b28', none: '#3f4a57' };

// La conexión se da por perdida si en este tiempo no llega nada del servidor. En una sana llega algo cada segundo y, si solo
// faltan datos de las estaciones, la consulta de versión sigue contestando cada 4 s
const LOST_AFTER_MS = 6000;
// Un WebSocket más callado que esto ya no sirve, aunque siga abierto: el servidor manda un latido cada 10 s
const DEAD_SOCKET_MS = 15000;

const STATION_STATUS_KEYS = {
  'Recibiendo': 'seedlink.statusReceiving',
  'En línea': 'seedlink.statusOnline',
  'Disparo STA/LTA': 'seedlink.statusTrigger',
  'Sin datos': 'seedlink.statusNoData',
  'Reposo': 'seedlink.statusIdle'
};

// Los valores de estado se comparan en español; la etiqueta solo se traduce al mostrarla.
function stationStatusLabel(status) {
  const key = STATION_STATUS_KEYS[status];
  return key ? t(key) : status;
}

// Estados de conexión del pool: 'Done', 'Connecting', 'timed out' o texto del servidor.
function serverStatusLabel(status) {
  if (status === 'Done') return t('seedlink.statusConnected');
  if (status && status.includes('timed out')) return t('seedlink.statusTimeout');
  if (status === 'Connecting') return t('seedlink.statusConnecting');
  return status || t('seedlink.statusWaiting');
}

// Si el historial no carga, cuánto se espera para volver a pedirlo
const HISTORY_RETRY_MS = 5000;

// Mensajes que trae la reproducción de un sismo grabado (con el id de la simulación). Mientras dura, los mismos
// tipos que llegan en vivo se ignoran: el monitor muestra solo lo grabado
// Tiempo para leer el aviso de versión nueva antes de recargar la página
const RELOAD_NOTICE_MS = 2500;
const REPLAYED_TYPES = new Set([
  'seismic_data', 'station_batch_update', 'seismic_candidate', 'earthquake_detected', 'earthquake_cancelled',
  'swarm_data', 'station_waveform', 'narrator_speak', 'trigger_alerta_sismica', 'stop_alerta_sismica', 'sismosmp_signal',
]);

/** Las simulaciones del estado que manda el servidor: varias a la vez, o una sola como antes */
function simulationItems(snapshot) {
  if (Array.isArray(snapshot?.simulations)) return snapshot.simulations.filter((item) => item?.simulation);
  return snapshot?.simulation ? [{ simulation: snapshot.simulation, event: snapshot.event, candidate: snapshot.candidate }] : [];
}

/** Sismo de otro país: se ve en el mapa del mundo */
const isInternational = (ev) => Boolean(ev.isInter || ev.category === 'inter' || /inter|usgs/i.test(ev.source || ''));

export class SeedLinkUIManager {
  constructor(engine) {
    this.engine = engine;
    this.ws = null;

    // Catálogos locales
    this.stations = new Map();
    this.servers = [];
    this.earthquakes = [];
    this.historyRequestSequence = 0;
    this.historyEndpoint = null; // de dónde es la lista; null en la simulación de un día pasado
    this.historyStatus = 'loading'; // 'loading' | 'failed' | 'ready'
    this.historyLoads = 0; // veces que se ha pedido
    this.historyShown = 0; // cuál de ellas es la que se ve
    this.pickedQuakeId = null; // sismo del historial que la persona eligió ver

    // Al cambiar la fuente del historial en ajustes, recargar la lista desde el endpoint elegido
    window.addEventListener(DISPLAY_SETTINGS_EVENT, (e) => {
      if (e.detail?.historySource) this.loadEarthquakeHistory();
    });

    // Filtros de búsqueda
    this.stationSearchQuery = '';
    this.stationFilterMode = 'all'; // 'all' | 'online' | 'trigger' | 'ig' | 'am'

    // Estación activa en el oscilograma Swarm
    this.activeStation = null;

    // Pestaña activa en el modal SeedLink: 'stations' | 'servers'
    this.activeTab = 'stations';

    // Elementos DOM
    this.modalEl = document.getElementById('seedlinkModal');
    this.swarmPanelEl = document.getElementById('swarmPanel');

    this.swarm = new SwarmView(document.getElementById('waveformCanvas'), document.getElementById('staltaCanvas'));

    // Control de versión de arranque del servidor (para refrescar a todos los clientes al actualizarse el servidor)
    this.currentServerBootId = null;
    try {
      if (typeof sessionStorage !== 'undefined') {
        this.currentServerBootId = sessionStorage.getItem('sismosmex_server_boot_id') || null;
      }
    } catch (_) {}
    this.isReloadingDueToUpdate = false;
    this.announcedTriggerStations = new Map(); // stCode -> timestamp
    this.connectionState = 'disconnected'; // 'connected' | 'disconnected'
    this.lastMessageAt = Date.now(); // último mensaje del WebSocket
    this.lastAnswerAt = Date.now(); // última respuesta a la consulta de versión
    this.lastMessageClock = clockNow(); // lo que marcaba el reloj con el último mensaje: ahí se queda sin conexión
    this.onConnectionStatusChange = null;

    this.initDomEvents();
    this.initWebSocket();
    this.fetchInitialData();
    this.startSwarmRenderLoop();
    this.startPeriodicRefresh();

    // Hook al motor de mapa cuando se selecciona una estación
    this.engine.onStationSelect = (station) => {
      this.openSwarmViewer(station);
    };
    window.addEventListener('sismosmex:languagechange', () => {
      if (this.activeStation) this.renderSwarmHeader();
    });
    phoneLayout.addEventListener('change', (e) => {
      if (e.matches && this.activeStation) this.closeSwarmViewer();
    });
  }

  initDomEvents() {
    // Botones del menú para abrir el panel SeedLink
    const btnMenu = document.getElementById('btnMenuSeedlink');
    const btnSidebar = document.getElementById('btnSidebarSeedlink');
    const btnToolbar = document.getElementById('btnToolbarSeedlink');

    const openModal = () => this.openSeedlinkModal();
    if (btnMenu) btnMenu.addEventListener('click', openModal);
    if (btnSidebar) btnSidebar.addEventListener('click', openModal);
    if (btnToolbar) btnToolbar.addEventListener('click', openModal);

    // Botones de cierre del modal
    const btnClose = document.getElementById('btnSeedlinkModalClose');
    const btnCancel = document.getElementById('btnSeedlinkModalCancel');
    const closeModal = () => this.closeSeedlinkModal();

    if (btnClose) btnClose.addEventListener('click', closeModal);
    if (btnCancel) btnCancel.addEventListener('click', closeModal);

    // Cerrar con Escape
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (this.modalEl && this.modalEl.classList.contains('open')) {
          this.closeSeedlinkModal();
        } else if (this.swarmPanelEl && this.swarmPanelEl.classList.contains('open')) {
          this.closeSwarmViewer();
        }
      }
    });

    // Pestañas del modal SeedLink
    const tabStations = document.getElementById('tabBtnStations');
    const tabServers = document.getElementById('tabBtnServers');
    if (tabStations) {
      tabStations.addEventListener('click', () => {
        this.switchTab('stations');
      });
    }
    if (tabServers) {
      tabServers.addEventListener('click', () => {
        this.switchTab('servers');
      });
    }

    // Buscador de estaciones
    const searchInput = document.getElementById('stationSearchInput');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        this.stationSearchQuery = e.target.value.toLowerCase().trim();
        this.renderStationsTable();
      });
    }

    // Filtros rápidos
    document.querySelectorAll('.station-filter-chip').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        document.querySelectorAll('.station-filter-chip').forEach((b) => b.classList.remove('active'));
        e.currentTarget.classList.add('active');
        this.stationFilterMode = e.currentTarget.getAttribute('data-filter') || 'all';
        this.renderStationsTable();
      });
    });

    // Botón de reconectar todos los servidores
    const btnReconnectAll = document.getElementById('btnSeedlinkReconnectAll');
    if (btnReconnectAll) {
      btnReconnectAll.addEventListener('click', () => {
        fetch('/api/reconnect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        }).then(() => {
          this.fetchInitialData();
        }).catch(() => {});
      });
    }

    // Control de cierre del visor Swarm
    const btnSwarmClose = document.getElementById('btnSwarmClose');
    if (btnSwarmClose) btnSwarmClose.addEventListener('click', () => this.closeSwarmViewer());
  }

  openSeedlinkModal() {
    if (this.modalEl) {
      this.modalEl.classList.add('open');
      this.renderSummaryCounters();
      this.renderStationsTable();
      this.renderServersTable();
    }
  }

  closeSeedlinkModal() {
    if (this.modalEl) {
      this.modalEl.classList.remove('open');
    }
  }

  switchTab(tab) {
    this.activeTab = tab;
    const tabStations = document.getElementById('tabBtnStations');
    const tabServers = document.getElementById('tabBtnServers');
    const viewStations = document.getElementById('viewTabStations');
    const viewServers = document.getElementById('viewTabServers');

    if (tab === 'stations') {
      if (tabStations) tabStations.classList.add('active');
      if (tabServers) tabServers.classList.remove('active');
      if (viewStations) viewStations.style.display = 'flex';
      if (viewServers) viewServers.style.display = 'none';
      this.renderStationsTable();
    } else {
      if (tabStations) tabStations.classList.remove('active');
      if (tabServers) tabServers.classList.add('active');
      if (viewStations) viewStations.style.display = 'none';
      if (viewServers) viewServers.style.display = 'flex';
      this.renderServersTable();
    }
  }

  initWebSocket() {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const host = window.location.host;
    const wsUrl = `${proto}//${host}/ws`;

    console.log(`[SeedLinkUI] Conectando WebSocket a ${wsUrl}...`);
    this.ws = new WebSocket(wsUrl);
    this.socketCreatedAt = Date.now();

    this.ws.onopen = () => {
      console.log('[SeedLinkUI] WebSocket conectado con backend');
      this.requestSwarmTrace();
      this.sendVisibility();
    };

    // En segundo plano el servidor manda lo urgente al instante y el resto más espaciado
    if (!this.visibilityListener) {
      this.visibilityListener = () => {
        this.lastAnswerAt = Date.now(); // en segundo plano el navegador espacia las consultas
        this.sendVisibility();
      };
      document.addEventListener('visibilitychange', this.visibilityListener);
      window.addEventListener('offline', () => this.setConnectionState('disconnected'));
    }

    this.ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        this.noteMessage(msg);
        this.handleWsMessage(msg);
      } catch (err) {
        console.warn('[SeedLinkUI] Error parseando mensaje WS:', err);
      }
    };

    this.ws.onclose = () => this.reconnectWebSocket();

    this.ws.onerror = () => {
      this.setConnectionState('disconnected');
    };
  }

  reconnectWebSocket(delayMs = 3000) {
    console.log(`[SeedLinkUI] WebSocket cerrado. Reintentando en ${delayMs / 1000} s...`);
    this.setConnectionState('disconnected');
    this.engine.setCandidateEstimate(null);
    this.onServerLost?.();
    setTimeout(() => this.initWebSocket(), delayMs);
  }

  /** Cualquier mensaje prueba que hay conexión, y los que traen la hora del servidor ponen en hora el reloj */
  noteMessage(msg) {
    if (msg.type === 'initial_state') syncClock(msg.serverTime);
    else if (msg.type === 'server_heartbeat') syncClock(msg.timestamp);
    this.lastMessageAt = Date.now();
    this.lastMessageClock = clockNow();
    if (this.connectionState === 'connected') return;
    this.setConnectionState('connected');
    this.askServerVersion(); // para tener el ping cuanto antes
  }

  /**
   * Pregunta la versión del servidor, para recargar la página cuando se actualiza. Lo que tarda en contestar es el ping que
   * marca la señal (ping-signal.js)
   */
  askServerVersion() {
    fetch(PING_URL)
      .then((r) => {
        this.lastAnswerAt = Date.now();
        return r.json();
      })
      .then((data) => {
        if (data && data.serverBootId) {
          this.handleServerUpdate(data.serverBootId, 'sondeo_http');
        }
      })
      .catch(() => {});
  }

  /** El navegador no avisa cuando la red se va sin cerrar la conexión (al apagarse el módem, por ejemplo): se nota en el silencio */
  checkConnection() {
    const now = Date.now();
    const silence = now - this.lastMessageAt;
    const nothingArrives = !document.hidden && Math.min(silence, now - this.lastAnswerAt) > LOST_AFTER_MS;
    if (nothingArrives || silence > DEAD_SOCKET_MS) this.setConnectionState('disconnected');

    const isOpening = this.ws.readyState <= WebSocket.OPEN; // abriéndose o abierto
    if (isOpening && Math.min(silence, now - this.socketCreatedAt) > DEAD_SOCKET_MS) {
      this.ws.onmessage = this.ws.onerror = this.ws.onclose = null;
      this.ws.close();
      this.reconnectWebSocket(0);
    }
  }

  sendVisibility() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'visibility', hidden: Boolean(document.hidden) }));
    }
  }

  setConnectionState(state) {
    if (this.connectionState !== state) {
      this.connectionState = state;
      if (typeof this.onConnectionStatusChange === 'function') {
        this.onConnectionStatusChange(state);
      }
    }
  }

  /** Muestra en el mapa la estimación del epicentro mientras no hay un sismo declarado (sin sonido ni historial) */
  handleSeismicCandidate(candidate, serverTime) {
    const estimate = candidate?.estimate;
    if (!estimate) {
      this.engine.setCandidateEstimate(null);
      return;
    }
    this.engine.setCandidateEstimate({
      lat: estimate.latitude,
      lon: estimate.longitude,
      // Con el reloj del servidor en ambos extremos: el del navegador puede estar desfasado
      elapsedMs: (serverTime ?? Date.now()) - Date.parse(estimate.originTime),
    });
  }

  fetchInitialData() {
    this.reloadStationsAndServers();
  }

  startPeriodicRefresh() {
    // Si WebSocket está conectado, las estaciones y paquetes fluyen en tiempo real por el socket.
    // Solo consultar la API si el WebSocket NO está abierto (fallback cada 5s),
    // o como sincronización de fondo suave cada 30s sin destruir la UI.
    setInterval(() => {
      const isWsConnected = this.ws && this.ws.readyState === WebSocket.OPEN;
      if (!isWsConnected) {
        this.reloadStationsAndServers();
      }
      // Solo pedir de nuevo la señal si el visor Swarm está abierto y aún no la ha recibido
      if (this.swarm.trace.isEmpty) this.requestSwarmTrace();
    }, 5000);

    // Repaso suave cada 3 min, solo con la página a la vista: los datos ya llegan en vivo por el WebSocket
    // (la lista completa pesa ~250 KB y pedirla cada 30 s gastaba casi 1 GB al día por página)
    setInterval(() => {
      const isWsConnected = this.ws && this.ws.readyState === WebSocket.OPEN;
      if (isWsConnected && !document.hidden) {
        this.reloadStationsAndServers();
      }
    }, 180000);

    setTimeout(() => this.askServerVersion(), 2000); // antes compite con lo más pesado de la descarga inicial
    setInterval(() => this.askServerVersion(), 4000);
    setInterval(() => this.checkConnection(), 1000);
  }

  /** Pide al servidor la señal de la estación abierta en el visor Swarm, reciente y en vivo */
  requestSwarmTrace() {
    if (this.activeStation && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'set_active_station', station: this.activeStation.code }));
    }
  }

  isSwarmStation(code) {
    return Boolean(this.activeStation) && this.activeStation.code.trim().toUpperCase() === code;
  }

  reloadStationsAndServers() {
    // 1. Recargar datos de estaciones sísmicas (en una reproducción, las estaciones son las grabadas)
    if (!this.simulation?.replay) fetch('/api/stations')
      .then((r) => r.json())
      .then((stations) => {
        if (Array.isArray(stations)) {
          for (const st of stations) {
            this.stations.set(st.code, st);
          }
          this.engine.syncLiveStations(stations);
          this.renderSummaryCounters();
          this.updateAllStationRowsLive();
        }
      })
      .catch(() => {});

    // 2. Recargar datos de servidores SeedLink
    fetch('/api/servers')
      .then((r) => r.json())
      .then((data) => {
        if (data && Array.isArray(data.servers)) {
          this.servers = data.servers;
          this.renderSummaryCounters();
          this.updateAllServerRowsLive();
        }
      })
      .catch(() => {});

    // 3. Recargar catálogo histórico de eventos sísmicos
    this.loadEarthquakeHistory();
  }

  /** Carga el historial desde el endpoint elegido en ajustes (monitor con respaldo SSN, o solo SSN). */
  loadEarthquakeHistory() {
    // Durante la simulación de un día pasado se queda el historial de ese día; el real vuelve al terminar
    if (this.simulation?.past) return Promise.resolve();
    const endpoint = getHistorySource() === 'ssn' ? '/api/events/ssn' : '/api/events';
    if (this.historyEndpoint !== endpoint) {
      // Lo que hay en pantalla es de otra fuente o de una simulación: se quita y se ve que lo nuevo está cargando
      this.historyEndpoint = endpoint;
      this.historyStatus = 'loading';
      this.historyRequestSequence++;
      this.earthquakes = [];
      this.showHistoryLoading(true);
    }
    const requestSequence = this.historyRequestSequence;
    const load = ++this.historyLoads;
    return fetch(endpoint)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((events) => {
        if (!Array.isArray(events)) throw new Error('Respuesta de historial inválida');
        // Llegó un sismo mientras cargaba, o ya se ve una respuesta más nueva: esta no se usa
        if (requestSequence !== this.historyRequestSequence || load < this.historyShown) return this.retryHistory();
        this.historyShown = load;
        this.historyStatus = 'ready';
        this.earthquakes = events;
        // El repaso de cada pocos minutos no quita de la tarjeta de arriba el sismo que la persona eligió ver
        const shownId = this.engine.state.lastSavedEvent?.id;
        if (shownId !== this.pickedQuakeId || !events.some((event) => event.id === shownId)) this.showLatestQuake();
        this.renderEarthquakeHistory();
      })
      .catch((err) => {
        console.error('[SeedLinkUI] No se pudo cargar el historial:', err);
        if (this.historyStatus === 'loading' && requestSequence === this.historyRequestSequence) {
          this.historyStatus = 'failed';
          this.renderEarthquakeHistory();
        }
        this.retryHistory();
      });
  }

  /** Mientras no haya una lista cargada, vuelve a pedirla en unos segundos */
  retryHistory() {
    clearTimeout(this.historyRetry);
    if (this.historyStatus === 'ready') return;
    this.historyRetry = setTimeout(() => {
      if (this.historyStatus !== 'ready') this.loadEarthquakeHistory();
    }, HISTORY_RETRY_MS);
  }

  /** Cambia entre las tarjetas de muestra (cargando) y la lista del historial, que entra con un fundido corto */
  showHistoryLoading(loading) {
    const loadingEl = document.getElementById('historyLoading');
    const listEl = document.getElementById('historyList');
    if (!loadingEl || !listEl || loadingEl.hidden === !loading) return;
    loadingEl.hidden = !loading;
    listEl.hidden = loading;
    if (!loading) listEl.animate?.([{ opacity: 0 }, { opacity: 1 }], 250);
  }

  /** El último sismo confirmado del historial en la tarjeta de arriba y en el mapa */
  showLatestQuake() {
    const latest = this.earthquakes.find((event) => event.status === 'CONFIRMED' || event.confirmed === true);
    this.engine.setLastSavedEvent(latest || null);
  }

  updateAllStationRowsLive() {
    const tbody = document.getElementById('seedlinkStationsTableBody');
    if (!tbody || tbody.children.length === 0 || tbody.querySelector('.table-empty-row')) {
      if (this.activeTab === 'stations') {
        this.renderStationsTable();
      }
      return;
    }

    this.stations.forEach((st) => {
      const elAccel = document.getElementById(`row-accel-${st.code}`);
      const elBar = document.getElementById(`row-bar-${st.code}`);
      const elAmp = document.getElementById(`row-amp-${st.code}`);
      const elStatus = document.getElementById(`row-status-${st.code}`);
      const elDelay = document.getElementById(`row-delay-${st.code}`);
      const elPga = document.getElementById(`row-pga-${st.code}`);

      const hasData = (st.packetCount > 0) && (st.status !== 'Sin datos');
      const accel = hasData ? (st.acceleration || 0) : 0;
      const accelStr = hasData ? (st.accelerationStr || `${accel.toFixed(3)} gal`) : '—';
      const ampStr = hasData ? (st.ampStr || `${(st.amp || 0).toFixed(1)} µm/s`) : '—';
      const pgaStr = hasData ? (st.pgaStr || `${(st.pga || accel).toFixed(3)} gal`) : '—';
      const delayStr = hasData ? (st.delay || '—') : '—';

      if (elAccel) elAccel.innerText = accelStr;
      if (elBar) {
        const barWidth = hasData ? Math.min(100, Math.max(3, (accel / 2.0) * 100)) : 0;
        const barColor = accel > 5.0 ? '#dc2626' : accel > 1.0 ? '#f97316' : accel > 0.1 ? '#efdd38' : '#32bcef';
        elBar.style.width = `${barWidth}%`;
        elBar.style.background = barColor;
      }
      if (elAmp) elAmp.innerText = ampStr;
      if (elStatus) {
        const statusClass = st.triggered
          ? 'status-badge-trigger'
          : (st.status === 'Recibiendo' || st.status === 'En línea')
          ? 'status-badge-online'
          : (st.status === 'Reposo')
          ? 'status-badge-idle'
          : 'status-badge-nodata';
        elStatus.className = `status-pill-badge ${statusClass}`;
        elStatus.innerHTML = `<span class="status-dot"></span> ${stationStatusLabel(st.status)}`;
      }
      if (elDelay) elDelay.innerText = delayStr;
      if (elPga) elPga.innerText = pgaStr;
    });
  }

  updateAllServerRowsLive() {
    const tbody = document.getElementById('seedlinkServersTableBody');
    if (!tbody || tbody.children.length === 0 || tbody.querySelector('.table-empty-row')) {
      if (this.activeTab === 'servers') {
        this.renderServersTable();
      }
      return;
    }

    for (const s of this.servers) {
      const elStatus = document.getElementById(`srv-status-${s.id}`);
      const elTelem = document.getElementById(`srv-telem-${s.id}`);
      if (elStatus) {
        const isDone = s.status === 'Done';
        const isTimeout = s.status && s.status.includes('timed out');
        const statusClass = isDone
          ? 'server-status-done'
          : isTimeout
          ? 'server-status-timeout'
          : 'server-status-error';
        elStatus.className = `server-status-pill ${statusClass}`;
        elStatus.innerText = serverStatusLabel(s.status);
      }
      if (elTelem) {
        elTelem.innerText = `${(s.packetsReceived || 0).toLocaleString()} pkts • ${s.bitrateKbps || 0} kbps`;
      }
    }
  }

  handleWsMessage(msg) {
    if (!msg) return;

    // 0. Orden explícita de recarga difundida por el servidor (ej. despliegue, reinicio o CLI)
    if (msg.type === 'reload_clients') {
      if (msg.serverBootId) {
        try {
          if (typeof sessionStorage !== 'undefined') {
            sessionStorage.setItem('sismosmex_server_boot_id', msg.serverBootId);
          }
        } catch (_) {}
      }
      this.forceClientReload(msg.reason || 'servidor_actualizado');
      return;
    }

    // 0.1 Sincronización automática de versión del servidor: si el serverBootId cambió, refrescar cliente
    if (msg.serverBootId) {
      this.handleServerUpdate(msg.serverBootId, msg.type || 'sincronizacion_ws');
    }

    if (msg.type === 'server_heartbeat') {
      return;
    }

    // Mensaje informativo del comando info (consola o WhatsApp): bajo el reloj, y el narrador lo lee al publicarse
    if (msg.type === 'info_message') {
      this.applyInfoMessage(msg.message, msg.serverTime, { narrate: true });
      return;
    }

    // Paquetes de varias estaciones en un solo mensaje: cada uno se procesa como antes
    if (msg.type === 'seismic_batch') {
      if (Array.isArray(msg.items)) {
        for (const item of msg.items) this.handleWsMessage({ ...item, type: 'seismic_data' });
      }
      return;
    }

    // Simulación realista (comando sim del servidor); pueden correr varias a la vez
    if (msg.type === 'simulation_start') {
      this.startSimulation(msg.simulation, msg.history, msg.serverTime, null, { joined: Boolean(msg.joined) });
      return;
    }
    if (msg.type === 'simulation_end') {
      // Cancelada con "cancel" o "cancelar": su sismo queda como cancelado, igual que uno real. Las demás siguen
      if (this.isRunningSimulation(msg.id)) this.endSimulation({ id: msg.id, cancelled: msg.reason === 'cancelled' });
      return;
    }
    // El servidor adelantó el reloj simulado (al terminar el sismo, a 10 s de la alerta de tsunami)
    if (msg.type === 'simulation_clock') {
      if (this.isRunningSimulation(msg.id) && Number.isFinite(msg.virtualTime)) {
        setSimulationClock(this.simulation, msg.virtualTime);
        this.onSimulationChange?.(this.simulation);
      }
      return;
    }
    const simulationId = msg.simulationId || msg.event?.simulationId;
    if (this.simulation?.replay) {
      // Reproducción de un sismo grabado: lo que trae su id es lo grabado y se procesa como si fuera en vivo
      if (simulationId && !this.isRunningSimulation(simulationId)) return;
      if (!simulationId && REPLAYED_TYPES.has(msg.type)) {
        // Un sismo real manda sobre la reproducción; los demás datos en vivo se ignoran mientras dura
        if (msg.type === 'earthquake_detected' && msg.event) this.endSimulation();
        else return;
      }
    } else if (this.simulation) {
      // El visor Swarm muestra la señal simulada y los posibles sismos son solo los de la simulación
      if (msg.type === 'swarm_data' || msg.type === 'station_waveform') return;
      if (msg.type === 'seismic_candidate' && !this.isRunningSimulation(simulationId)) return;
      if (simulationId && !this.isRunningSimulation(simulationId)) return;
      // Un sismo real manda sobre las simulaciones
      if (msg.type === 'earthquake_detected' && msg.event && !simulationId) this.endSimulation();
      // Con varias a la vez, el posible sismo de una no borra el de otra
      if (msg.type === 'seismic_candidate') {
        this.showSimulationCandidate(simulationId, msg.candidate, msg.serverTime);
        return;
      }
    } else if (simulationId) {
      return; // Restos de una simulación que ya terminó
    }

    if (msg.type === 'initial_state') {
      // Al reconectarse a media simulación, la misma simulación sigue: no se reinicia el sismo ni las estaciones
      const sameSimulation = simulationItems(msg.simulation).some((item) => this.isRunningSimulation(item.simulation.id));
      if (Array.isArray(msg.stations) && !(sameSimulation && this.simulation?.replay)) {
        for (const st of msg.stations) {
          this.stations.set(st.code, st);
        }
        this.engine.syncLiveStations(msg.stations);
      }
      if (Array.isArray(msg.servers)) {
        this.servers = msg.servers;
      }
      if (Array.isArray(msg.events) && !sameSimulation) {
        // Regla: al reiniciar el servidor o reconectar, reiniciar los eventos activos (no cargarlos en propagación activa)
        this.engine.clearActiveEvent();
        this.handleSeismicCandidate(msg.seismicCandidate, msg.serverTime);
        // El endpoint también informa el respaldo SSN cuando MongoDB no está disponible.
        if (getHistorySource() !== 'ssn') this.loadEarthquakeHistory();
      }
      this.renderSummaryCounters();
      this.renderStationsTable();
      this.renderServersTable();
      // Un monitor que se conecta a media simulación entra en ella; si terminó mientras estaba desconectado, sale.
      // Va antes que los tsunamis: sus horas de llegada se comparan con el reloj de la simulación
      if (sameSimulation) this.continueSimulation(msg.simulation);
      else if (msg.simulation) this.resumeSimulation(msg.simulation);
      else if (this.simulation) this.endSimulation();
      this.onTsunamiState?.(msg.tsunami);
      // El que sigue vigente se muestra por el tiempo que le queda, sin volver a leerlo
      this.applyInfoMessage(msg.infoMessage, msg.serverTime);
    } else if (msg.type === 'tsunami_state') {
      this.onTsunamiState?.(msg.state);
    } else if (msg.type === 'sismosmp_signal') {
      this.showSismosMpNotification(msg);
    } else if (msg.type === 'narrator_speak') {
      if (this.engine?.audioManager?.narrator && msg.text) {
        this.engine.audioManager.narratePhrase(msg.text, { urgent: Boolean(msg.urgent), shareKey: `server:${msg.text}`, shareWindowMs: 8000 });
      }
    } else if (msg.type === 'trigger_alerta_sismica') {
      if (typeof window.alertaSismica === 'function') {
        window.alertaSismica(msg.duracion, msg.tipo, msg.nivel, msg.estados);
      }
    } else if (msg.type === 'stop_alerta_sismica') {
      if (typeof window.detenerAlerta === 'function') {
        window.detenerAlerta(true);
      }
    } else if (msg.type === 'earthquake_detected') {
      if (msg.event) {
        this.historyRequestSequence++;
        this.handleEarthquakeDetected(msg.event);
        this.keepStationArrivals(msg.event);
      }
    } else if (msg.type === 'international_earthquake') {
      if (msg.event) this.handleInternationalEarthquake(msg.event);
    } else if (msg.type === 'seismic_candidate') {
      this.handleSeismicCandidate(msg.candidate, msg.serverTime);
    } else if (msg.type === 'earthquake_cancelled') {
      this.handleEarthquakeCancelled(msg);
    } else if (msg.type === 'earthquake_removed') {
      // Quitado del historial con el comando "borrar": sin sonido
      const id = String(msg.eventId || '');
      if (id) {
        this.earthquakes = this.earthquakes.filter((e) => e.id !== id);
        if (this.engine?.state?.activeEvents?.some((ev) => ev.id === id)) this.engine.clearActiveEvent(id);
        if (this.engine?.state?.lastSavedEvent?.id === id) this.engine.setLastSavedEvent(null);
        this.renderEarthquakeHistory();
      }
    } else if (msg.type === 'earthquake_history_cleared') {
      if (getHistorySource() !== 'ssn') {
        this.historyRequestSequence++;
        this.historyStatus = 'ready';
        this.earthquakes = [];
        this.engine.setLastSavedEvent(null);
        this.renderEarthquakeHistory();
      }
    } else if (msg.type === 'station_batch_update') {
      if (Array.isArray(msg.stations)) {
        for (const st of msg.stations) {
          this.stations.set(st.code, st);
        }
        this.engine.syncLiveStations(msg.stations);
        this.renderSummaryCounters();
        if (this.activeTab === 'stations') {
          this.updateAllStationRowsLive();
        }
      }
    } else if (msg.type === 'seedlink_server_status') {
      // Ahora llega solo el servidor que cambió (antes, la lista completa cada vez)
      if (!Array.isArray(msg.servers) && msg.server?.id) {
        const index = this.servers.findIndex((s) => s.id === msg.server.id);
        msg.servers = index >= 0 ? this.servers.map((s, i) => (i === index ? msg.server : s)) : [...this.servers, msg.server];
      }
      if (Array.isArray(msg.servers)) {
        this.servers = msg.servers;
        this.renderSummaryCounters();
        if (this.activeTab === 'servers') {
          this.renderServersTable();
        }
      }
    } else if (msg.type === 'seismic_data') {
      const stationCode = msg.station ? (msg.station.includes('.') ? msg.station.split('.').pop().trim().toUpperCase() : msg.station.trim().toUpperCase()) : '';

      // Actualizar estación en memoria
      let st = this.stations.get(stationCode) || this.stations.get(msg.station);
      if (st) {
        st.acceleration = msg.acceleration !== undefined ? msg.acceleration : (msg.pga || st.acceleration);
        st.accelerationStr = msg.pgaStr || `${(st.acceleration || 0).toFixed(3)} gal`;
        st.amp = msg.amp !== undefined ? msg.amp : st.amp;
        st.ampStr = msg.ampStr || `${(st.amp || 0).toFixed(1)} µm/s`;
        st.status = msg.status || (msg.staLta?.triggered ? 'Disparo STA/LTA' : 'Recibiendo');
        st.delay = msg.delay || '0.5s';
        st.delaySec = msg.delaySec || 0.5;
        st.pga = msg.pga !== undefined ? msg.pga : (st.acceleration || 0);
        st.pgaStr = msg.pgaStr || `${st.pga.toFixed(3)} gal`;
        st.intensity = msg.intensity !== undefined ? msg.intensity : (st.intensity || 0);
        st.staLtaRatio = msg.staLta ? msg.staLta.ratio : (st.staLtaRatio || 1.0);
        st.triggered = msg.staLta ? msg.staLta.triggered : false;
        st.lastPacketTime = msg.endTime || new Date().toISOString();
        st.packetCount = (st.packetCount || 0) + 1;
        if (msg.serverSource) st.serverSource = msg.serverSource;
      } else {
        st = {
          code: stationCode,
          network: msg.network || 'AM',
          fullCode: `${msg.network || 'AM'}.${stationCode}`,
          site: stationCode,
          state: '',
          lat: 19.4,
          lon: -99.1,
          primaryChannel: msg.channel || 'EHZ',
          acceleration: msg.acceleration || msg.pga || 0,
          accelerationStr: msg.pgaStr || `${(msg.acceleration || msg.pga || 0).toFixed(3)} gal`,
          amp: msg.amp || 0,
          ampStr: msg.ampStr || `${(msg.amp || 0).toFixed(1)} µm/s`,
          status: msg.status || 'Recibiendo',
          delay: msg.delay || '0.5s',
          delaySec: msg.delaySec || 0.5,
          pga: msg.pga || 0,
          pgaStr: msg.pgaStr || `${(msg.pga || 0).toFixed(3)} gal`,
          intensity: msg.intensity || 0,
          staLtaRatio: msg.staLta ? msg.staLta.ratio : 1.0,
          triggered: msg.staLta ? msg.staLta.triggered : false,
          lastPacketTime: msg.endTime || new Date().toISOString(),
          packetCount: 1,
          serverSource: msg.serverSource || 'SeedLink',
        };
        this.stations.set(stationCode, st);
        if (this.activeTab === 'stations') {
          const rowExists = document.getElementById(`row-station-${stationCode}`);
          if (!rowExists) {
            this.renderStationsTable();
          }
        }
      }

      // Actualizar en el motor de mapa
      this.engine.updateStationFromSeedLink(msg);

      // 1. Detección Inicial (Triggers de Ondas P / Estaciones Locales - Plantilla 1)
      // Si la estación registra un disparo genuino con PGA notable y no hay un evento finalizado
      // (durante una simulación las estaciones que se anuncian son las de la simulación)
      // Solo antes de declararse el sismo y una vez por región: después, el boletín ya dice dónde fue
      if ((!this.simulation || this.simulation.replay) && !this.engine.state?.activeEvent && st.triggered && (st.pga || 0) >= 0.70 && !st.code.startsWith('AM.')) {
        const now = Date.now();
        const region = String(st.state || st.site || st.code).toLowerCase();
        const lastAnnounced = this.announcedTriggerStations.get(region) || 0;
        if (now - lastAnnounced > 60000) {
          this.announcedTriggerStations.set(region, now);
          if (this.engine.audioManager) {
            this.engine.audioManager.narrateTrigger(st);
          }
        }
      }

      // Si la fila de la estación está visible en pantalla, actualizarla puntualmente
      this.updateSingleStationRow(stationCode || msg.station);

      // Las cifras del visor Swarm son del mismo sensor que se dibuja
      if ((!this.simulation || this.simulation.replay) && this.isSwarmStation(stationCode) && msg.channel === this.swarm.trace.channel) {
        this.updateSwarmMetrics(msg);
      }
    } else if (msg.type === 'station_waveform' && this.isSwarmStation(msg.station)) {
      this.swarm.trace.load(msg.channel, msg.segments);
      this.renderSwarmHeader();
    } else if (msg.type === 'swarm_data' && this.isSwarmStation(msg.station)) {
      if (msg.channel === this.swarm.trace.channel) {
        this.swarm.trace.append(msg.segment);
      } else {
        // La estación cambió de sensor: se vuelve a cargar completa
        this.requestSwarmTrace();
      }
    }
  }

  renderSummaryCounters() {
    const totalStEl = document.getElementById('statTotalStations');
    const onlineStEl = document.getElementById('statOnlineStations');
    const connectedServersEl = document.getElementById('statConnectedServers');
    const maxPgaEl = document.getElementById('statMaxPga');

    const total = this.stations.size;
    let online = 0;
    let maxPga = 0;

    this.stations.forEach((st) => {
      if (st.status === 'Recibiendo' || st.status === 'En línea' || st.status === 'Disparo STA/LTA') {
        online++;
      }
      if (st.pga > maxPga) maxPga = st.pga;
    });

    const connectedServers = this.servers.filter((s) => s.status === 'Done').length;
    const totalServers = this.servers.length || 25;

    if (totalStEl) totalStEl.innerText = total.toLocaleString();
    if (onlineStEl) onlineStEl.innerText = online.toLocaleString();
    if (connectedServersEl) connectedServersEl.innerText = `${connectedServers} / ${totalServers}`;
    if (maxPgaEl) maxPgaEl.innerText = `${maxPga.toFixed(3)} gal`;
  }

  getChannelBadgeHtml(channelCode) {
    const raw = (channelCode || 'BHZ').toUpperCase().trim();
    const prefix = raw.slice(0, 2);
    const last = raw.slice(-1);
    
    let typeClass = 'chan-badge-bb';
    let typeTitle = t('seedlink.typeBroadband');
    let label = raw;

    if (prefix === 'HN' || prefix === 'EN' || prefix === 'BN' || raw.includes('ACC')) {
      typeClass = 'chan-badge-accel';
      typeTitle = t('seedlink.typeStrong');
    } else if (prefix === 'EH' || prefix === 'SH') {
      typeClass = 'chan-badge-sp';
      typeTitle = t('seedlink.typeShort');
    }

    const isZ = last === 'Z';
    const orientText = isZ ? t('seedlink.orientVertical') : last;
    return `
      <span class="chan-badge ${typeClass}" title="${t('seedlink.chanTitle', { label, type: typeTitle, orient: orientText })}">
        ${isZ ? '<span class="chan-dot-z"></span>' : ''}
        ${label}
      </span>
    `;
  }

  renderStationsTable() {
    const tbody = document.getElementById('seedlinkStationsTableBody');
    if (!tbody) return;

    const list = Array.from(this.stations.values());
    const query = this.stationSearchQuery;
    const filter = this.stationFilterMode;

    const filtered = list.filter((st) => {
      // Búsqueda por texto
      if (query) {
        const full = `${st.code} ${st.network} ${st.primaryChannel || ''} ${st.site || ''} ${st.state || ''}`.toLowerCase();
        if (!full.includes(query)) return false;
      }
      // Filtros rápidos
      if (filter === 'online') {
        return st.status === 'Recibiendo' || st.status === 'En línea' || st.status === 'Disparo STA/LTA';
      }
      if (filter === 'trigger') {
        return st.triggered || st.status === 'Disparo STA/LTA';
      }
      if (filter === 'ig') {
        return st.network === 'IG';
      }
      if (filter === 'am') {
        return st.network === 'AM';
      }
      if (filter === 'gi') {
        return st.network === 'GI' || (st.state && st.state.toLowerCase().includes('guatemala')) || (st.networkName && st.networkName.toLowerCase().includes('guatemala'));
      }
      if (filter === 'sv') {
        return st.network === 'SV' || (st.state && st.state.toLowerCase().includes('salvador')) || (st.networkName && st.networkName.toLowerCase().includes('salvador'));
      }
      if (filter === 'hn') {
        return st.network === 'HN' || (st.state && st.state.toLowerCase().includes('honduras')) || (st.networkName && st.networkName.toLowerCase().includes('honduras'));
      }
      return true;
    });

    // Ordenar: primero los disparados/alertas, luego estaciones con datos recibidos, luego mayor aceleración
    filtered.sort((a, b) => {
      if (a.triggered && !b.triggered) return -1;
      if (!a.triggered && b.triggered) return 1;
      const aData = (a.packetCount > 0 && a.status !== 'Sin datos') ? 1 : 0;
      const bData = (b.packetCount > 0 && b.status !== 'Sin datos') ? 1 : 0;
      if (aData !== bData) return bData - aData;
      return (b.acceleration || 0) - (a.acceleration || 0);
    });

    if (filtered.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="8" class="table-empty-row">
            No se encontraron estaciones para el criterio seleccionado
          </td>
        </tr>`;
      return;
    }

    // Renderizar todas las estaciones de la red para permitir desplazamiento vertical completo
    let html = '';

    for (const st of filtered) {
      const hasData = (st.packetCount > 0) && (st.status !== 'Sin datos');
      const isOnline = st.status === 'Recibiendo' || st.status === 'En línea' || st.status === 'Disparo STA/LTA';
      const statusClass = st.triggered
        ? 'status-badge-trigger'
        : isOnline
        ? 'status-badge-online'
        : (st.status === 'Reposo')
        ? 'status-badge-idle'
        : 'status-badge-nodata';

      const channelHtml = this.getChannelBadgeHtml(st.primaryChannel || 'BHZ');
      const accel = hasData ? (st.acceleration || 0) : 0;
      const accelStr = hasData ? (st.accelerationStr || `${accel.toFixed(3)} gal`) : '—';
      const ampStr = hasData ? (st.ampStr || `${(st.amp || 0).toFixed(1)} µm/s`) : '—';
      const pgaStr = hasData ? (st.pgaStr || `${(st.pga || accel).toFixed(3)} gal`) : '—';
      const delayStr = hasData ? (st.delay || '—') : '—';

      // Ancho visual de la barra de aceleración (0 a 5 gal mapeado a 0-100%)
      const barWidth = hasData ? Math.min(100, Math.max(3, (accel / 2.0) * 100)) : 0;
      const barColor = accel > 5.0 ? '#dc2626' : accel > 1.0 ? '#f97316' : accel > 0.1 ? '#efdd38' : '#32bcef';

      html += `
        <tr class="station-row ${st.triggered ? 'row-triggered' : ''}" id="row-station-${st.code}" data-code="${st.code}">
          <td>
            <div class="station-identity-cell">
              <span class="station-network-tag ${st.network === 'AM' ? 'tag-am' : st.network === 'GI' ? 'tag-gi' : st.network === 'HN' ? 'tag-hn' : 'tag-ig'}">${st.network || 'IG'}</span>
              <div class="station-names">
                <span class="station-code-txt">${st.code}</span>
                <span class="station-site-txt">${st.site || st.code}</span>
              </div>
            </div>
          </td>
          <td>
            <div id="row-chan-${st.code}">${channelHtml}</div>
          </td>
          <td>
            <div class="metric-cell-group">
              <span class="metric-value-num" id="row-accel-${st.code}">${accelStr}</span>
              <div class="mini-bar-track">
                <div class="mini-bar-fill" id="row-bar-${st.code}" style="width: ${barWidth}%; background: ${barColor};"></div>
              </div>
            </div>
          </td>
          <td>
            <span class="amp-value-txt" id="row-amp-${st.code}">${ampStr}</span>
          </td>
          <td>
            <span class="status-pill-badge ${statusClass}" id="row-status-${st.code}">
              <span class="status-dot"></span>
              ${stationStatusLabel(st.status)}
            </span>
          </td>
          <td>
            <span class="delay-pill-txt" id="row-delay-${st.code}">${delayStr}</span>
          </td>
          <td>
            <div class="pga-cell-group">
              <span class="pga-num-txt" id="row-pga-${st.code}">${pgaStr}</span>
              ${hasData && st.intensity > 0 ? `<span class="mmi-tag">${getIntensityScale() === 'shindo' ? 'Shindo' : 'MMI'} ${formatIntensity(st.intensity)}</span>` : ''}
            </div>
          </td>
          <td style="text-align: right;">
            <button class="btn-action-swarm" data-station="${st.code}" title="${t('seedlink.viewSwarm')}">
              <span>〰️ Swarm</span>
            </button>
          </td>
        </tr>`;
    }

    tbody.innerHTML = html;

    // Asignar eventos de clic a las filas para abrir oscilograma
    tbody.querySelectorAll('.btn-action-swarm').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const code = btn.getAttribute('data-station');
        const st = this.stations.get(code);
        if (st) this.openSwarmViewer(st);
      });
    });

    tbody.querySelectorAll('.station-row').forEach((row) => {
      row.addEventListener('click', () => {
        const code = row.getAttribute('data-code');
        const st = this.stations.get(code);
        if (st) this.openSwarmViewer(st);
      });
    });
  }

  updateSingleStationRow(code) {
    const st = this.stations.get(code);
    if (!st) return;

    const elChan = document.getElementById(`row-chan-${code}`);
    const elAccel = document.getElementById(`row-accel-${code}`);
    const elBar = document.getElementById(`row-bar-${code}`);
    const elAmp = document.getElementById(`row-amp-${code}`);
    const elStatus = document.getElementById(`row-status-${code}`);
    const elDelay = document.getElementById(`row-delay-${code}`);
    const elPga = document.getElementById(`row-pga-${code}`);

    const hasData = (st.packetCount > 0) && (st.status !== 'Sin datos');
    const accel = hasData ? (st.acceleration || 0) : 0;
    const accelStr = hasData ? (st.accelerationStr || `${accel.toFixed(3)} gal`) : '—';
    const ampStr = hasData ? (st.ampStr || `${(st.amp || 0).toFixed(1)} µm/s`) : '—';
    const pgaStr = hasData ? (st.pgaStr || `${(st.pga || accel).toFixed(3)} gal`) : '—';
    const delayStr = hasData ? (st.delay || '—') : '—';

    if (elChan && st.primaryChannel) {
      elChan.innerHTML = this.getChannelBadgeHtml(st.primaryChannel);
    }
    if (elAccel) elAccel.innerText = accelStr;
    if (elBar) {
      const barWidth = hasData ? Math.min(100, Math.max(3, (accel / 2.0) * 100)) : 0;
      const barColor = accel > 5.0 ? '#dc2626' : accel > 1.0 ? '#f97316' : accel > 0.1 ? '#efdd38' : '#32bcef';
      elBar.style.width = `${barWidth}%`;
      elBar.style.background = barColor;
    }
    if (elAmp) elAmp.innerText = ampStr;
    if (elStatus) {
      const isOnline = st.status === 'Recibiendo' || st.status === 'En línea' || st.status === 'Disparo STA/LTA';
      const statusClass = st.triggered
        ? 'status-badge-trigger'
        : isOnline
        ? 'status-badge-online'
        : (st.status === 'Reposo')
        ? 'status-badge-idle'
        : 'status-badge-nodata';
      elStatus.className = `status-pill-badge ${statusClass}`;
      elStatus.innerHTML = `<span class="status-dot"></span> ${stationStatusLabel(st.status)}`;
    }
    if (elDelay) elDelay.innerText = delayStr;
    if (elPga) elPga.innerText = pgaStr;
  }

  updateStationTableDelays() {
    const now = monitorNow(); // en una reproducción, los paquetes son de esa fecha
    this.stations.forEach((st) => {
      const lastMs = st.lastPacketTime ? new Date(st.lastPacketTime).getTime() : 0;
      const diffSec = Math.round((now - lastMs) / 1000);
      st.delay = diffSec > 120 ? `${Math.round(diffSec / 60)}m` : `${diffSec}s`;
      const elDelay = document.getElementById(`row-delay-${st.code}`);
      if (elDelay) elDelay.innerText = st.delay;
    });
  }

  renderServersTable() {
    const tbody = document.getElementById('seedlinkServersTableBody');
    if (!tbody) return;

    if (this.servers.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="6" class="table-empty-row">
            ${t('seedlink.poolConnecting')}
          </td>
        </tr>`;
      return;
    }

    // Ordenar servidores: primero el servidor troncal primario SSN Nunca Muere
    const sortedServers = [...this.servers].sort((a, b) => {
      const aPrio = a.id === 'ssn' || a.isPrimary ? 1 : 2;
      const bPrio = b.id === 'ssn' || b.isPrimary ? 1 : 2;
      return aPrio - bPrio;
    });

    let html = '';
    for (const s of sortedServers) {
      const isPrimary = s.id === 'ssn' || s.isPrimary;
      const isDone = s.status === 'Done';
      const isTimeout = s.status && s.status.includes('timed out');

      const statusClass = isDone
        ? 'server-status-done'
        : isTimeout
        ? 'server-status-timeout'
        : 'server-status-error';

      const statusText = serverStatusLabel(s.status);

      html += `
        <tr class="server-table-row ${isPrimary ? 'server-row-primary' : ''}">
          <td style="font-weight: 700; color: #ffffff;">
            <div style="display: flex; align-items: center; gap: 8px;">
              ${isPrimary ? `<span class="primary-server-badge" title="${t('seedlink.primaryServer')}">${t('seedlink.trunkBadge')}</span>` : ''}
              <span>${s.name}</span>
            </div>
          </td>
          <td style="color: #32bcef; font-weight: 600; font-size: 1.1rem;">
            <span style="display: inline-flex; align-items: center; gap: 4px; background: rgba(50, 188, 239, 0.12); border: 1px solid rgba(50, 188, 239, 0.3); border-radius: 4px; padding: 2px 6px;">
              ${t('seedlink.privateLink')}
            </span>
          </td>
          <td style="color: #d5e0f5;">${s.port || 18000}</td>
          <td style="color: #efdd38; font-weight: 700;">${s.timeoutSec || 20}s</td>
          <td>
            <span class="server-status-pill ${statusClass}" id="srv-status-${s.id}">
              ${statusText}
            </span>
          </td>
          <td style="font-size: 1.1rem; color: ${isPrimary ? '#32bcef' : 'var(--text-blue)'};" id="srv-telem-${s.id}">
            ${(s.packetsReceived || 0).toLocaleString()} pkts • ${s.bitrateKbps || 0} kbps
          </td>
        </tr>`;
    }

    tbody.innerHTML = html;
  }

  /** Retraso de la última muestra recibida de la estación abierta en el visor Swarm */
  renderSwarmDelay() {
    const { lastPacketTime } = this.activeStation;
    if (this.simulation && !this.simulation.replay) {
      // La señal simulada llega con el retraso que usa el servidor para esa estación (1 a 8 s)
      const delay = Number(this.activeStation.delaySec);
      const sec = Number.isFinite(delay) ? Math.min(8, Math.max(1, delay)) : 2.5;
      this.renderSwarmMetric('Delay', sec.toFixed(1), 's', sec <= 2.5 ? 'good' : 'warn');
      return;
    }
    if (!lastPacketTime) {
      this.renderSwarmMetric('Delay', '—', '', 'none');
      return;
    }
    const sec = Math.max(0.1, (monitorNow() - new Date(lastPacketTime).getTime()) / 1000);
    const level = sec <= 2.5 ? 'good' : sec <= 15 ? 'warn' : 'bad';
    if (sec > 120) this.renderSwarmMetric('Delay', Math.round(sec / 60), 'min', level);
    else this.renderSwarmMetric('Delay', sec.toFixed(1), 's', level);
  }

  renderSwarmMetric(name, value, unit, level) {
    document.getElementById(`swarm${name}`).innerHTML = `${value}${unit ? `<small>${unit}</small>` : ''}`;
    document.getElementById(`swarm${name}Bar`).style.background = SWARM_LEVEL_COLORS[level] ?? level;
  }

  /** Cifras de la estación; sin datos se muestran vacías */
  renderSwarmMetrics(metrics) {
    const theme = panelTheme(metrics?.intensity || 0);
    const box = document.getElementById('swarmIntensity');
    box.style.background = theme.bg;
    box.style.color = theme.text;
    document.getElementById('swarmIntensityNum').innerText = !metrics ? '—' : metrics.intensity > 0 ? formatIntensity(metrics.intensity) : '0';

    if (!metrics) {
      this.renderSwarmMetric('Pga', '—', '', 'none');
      this.renderSwarmMetric('Ratio', '—', '', 'none');
      return;
    }
    const { pga, ratio, triggered } = metrics;
    this.renderSwarmMetric('Pga', Number((pga || 0).toPrecision(3)), 'gal', theme.bg);
    this.renderSwarmMetric('Ratio', (ratio || 0).toFixed(2), '', triggered ? 'bad' : ratio >= 3 ? 'warn' : 'good');
  }

  openSwarmViewer(station) {
    // El oscilograma (swarm) está desactivado en la vista móvil
    if (phoneLayout.matches) return;
    if (!this.isSwarmStation(station.code.trim().toUpperCase())) this.swarm.clear();
    // Las estaciones del mapa traen menos datos que las de la lista
    this.activeStation = this.stations.get(station.code) ?? station;
    if (this.swarmPanelEl) this.swarmPanelEl.classList.add('open');

    const st = this.activeStation;
    const hasData = st.packetCount > 0 && st.status !== 'Sin datos';
    this.renderSwarmHeader();
    this.renderSwarmMetrics(hasData ? { pga: st.pga, intensity: st.intensity, ratio: st.staLtaRatio, triggered: st.triggered } : null);
    this.renderSwarmDelay();
    this.renderSwarmPhases();
    this.requestSwarmTrace();
  }

  renderSwarmHeader() {
    const station = this.activeStation;
    const { trace } = this.swarm;
    const isAm = station.network === 'AM';
    const network = station.network || 'IG';
    const chan = (trace.channel || station.primaryChannel || (isAm ? 'EHZ' : 'BHZ')).toUpperCase();
    const sensor = chan[1] === 'N' ? 'seedlink.chanAccel' : isAm || /^[ES]H/.test(chan) ? 'seedlink.chanShort' : 'seedlink.chanBroadband';
    const sampleRate = trace.sampleRate || station.sampleRate || (isAm ? 100 : 20);
    const server = station.serverSource && station.serverSource !== '—' ? station.serverSource : isAm ? t('seedlink.amNode') : '';

    const details = [
      [chan, t(sensor), t(chan.endsWith('Z') ? 'seedlink.vertical' : 'seedlink.horizontal'), `${sampleRate} sps`],
      [isAm ? 'Raspberry Shake' : '', station.state, `${Number(station.lat).toFixed(3)}°, ${Number(station.lon).toFixed(3)}°`, server && t('seedlink.serverName', { server })],
    ];
    document.getElementById('swarmTitle').innerText = t('swarm.title', { code: `${network}.${station.code}` });
    document.getElementById('swarmPlace').innerText = station.site || station.name || station.code;
    document.getElementById('swarmDetails').innerHTML = details.map((line) => line.filter(Boolean).map(escapeHtml).join(' • ')).join('<br>');
  }

  /** Guarda en el sismo en curso las llegadas que midieron las estaciones, para marcarlas en el visor Swarm */
  keepStationArrivals(event) {
    const quake = this.engine.state?.activeEvents?.find((active) => active.id === event.id);
    if (!quake) return;
    quake.arrivals = event.stations;
    quake.originMs = event.timeEpoch;
  }

  /** Ondas P y S de cada sismo en curso en la estación abierta en el visor Swarm */
  swarmPhases() {
    return (this.engine.state?.activeEvents ?? []).map((quake) =>
      stationPhases(this.activeStation, { ...quake, originMs: quake.originMs ?? quake.startTimeEpoch }));
  }

  renderSwarmPhases() {
    // Si hay dos sismos, las horas son las del más reciente; en la gráfica se marcan ambos
    const phases = this.swarmPhases().at(-1) ?? [];
    document.getElementById('swarmPhases').innerHTML = phases.map(({ name, timeMs, detected }) => {
      const sec = Math.ceil((timeMs - monitorNow()) / 1000);
      const status = detected ? t('swarm.phaseDetected') : sec > 0 ? t('swarm.phaseIn', { n: sec }) : t('swarm.phaseEstimated');
      return `<div class="swarm-phase"><i style="background: ${PHASE_COLORS[name]};">${name}</i><b>${clockTime(timeMs)}</b><span>${status}</span></div>`;
    }).join('');
  }

  closeSwarmViewer() {
    this.activeStation = null;
    this.engine.selectedStation = null;
    if (this.swarmPanelEl) this.swarmPanelEl.classList.remove('open');
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'clear_active_station' }));
    }
  }

  updateSwarmMetrics(msg) {
    this.activeStation.lastPacketTime = msg.endTime;
    this.renderSwarmDelay();
    this.renderSwarmMetrics({ pga: msg.pga, intensity: msg.intensity, ratio: msg.staLta.ratio, triggered: msg.staLta.triggered });
  }

  startSwarmRenderLoop() {
    let lastTick = 0;
    const render = () => {
      if (this.activeStation && this.swarmPanelEl && this.swarmPanelEl.classList.contains('open')) {
        const now = Date.now();
        if (now - lastTick > 500) {
          lastTick = now;
          this.renderSwarmDelay();
          this.renderSwarmPhases();
        }
        if (this.simulation && !this.simulation.replay) this.feedSimulatedSwarm();
        this.renderSwarm();
      }
      requestAnimationFrame(render);
    };
    requestAnimationFrame(render);
  }

  // =========================================================================
  // SIMULACIÓN REALISTA (COMANDO sim DEL SERVIDOR)
  // =========================================================================

  /**
   * Entra en una simulación: el reloj pasa a la hora simulada, las estaciones se mueven con el escenario y, con fecha
   * pasada, el historial es el de esos días.
   */
  /** true si la simulación con ese id se está mostrando */
  isRunningSimulation(id) {
    return Boolean(id) && Boolean(this.simulations?.has(id));
  }

  /** La simulación más reciente, o null. Las que corren a la vez comparten el reloj y el historial */
  get simulation() {
    let latest = null;
    for (const simulation of this.simulations?.values() ?? []) latest = simulation;
    return latest;
  }

  set simulation(value) {
    this.simulations = new Map(value ? [[value.id, value]] : []);
  }

  /** El sismo que mueve las estaciones en una simulación */
  scenarioOfSimulation(simulation) {
    return {
      id: simulation.id,
      latitude: simulation.latitude,
      longitude: simulation.longitude,
      depth: simulation.depth,
      magnitude: simulation.magnitude,
      originMs: simulation.originMs,
      stations: simulation.stations,
    };
  }

  startSimulation(simulation, history, serverTime, virtualNow = null, { joined = false } = {}) {
    if (!simulation) return;
    // Se suma a las que ya corren (mismo reloj e historial) o empieza de cero. Las reproducciones van solas
    const joins = joined && Boolean(this.simulation) && !this.simulation.replay && !simulation.replay;
    if (this.simulation && !joins) this.endSimulation({ reloadHistory: !simulation.past });
    if (!this.simulations) this.simulations = new Map();
    this.simulations.set(simulation.id, simulation);
    const elapsedSinceStart = (serverTime ?? simulation.realStartMs) - simulation.realStartMs;
    setSimulationClock(simulation, virtualNow ?? simulation.startMs + elapsedSinceStart);

    if (joins) {
      // Su sismo y sus estaciones se suman; los sismos, el historial y el visor de las demás siguen igual
      this.engine.setScenario(this.scenarioOfSimulation(simulation));
      this.onSimulationChange?.(simulation);
      console.log(`[SeedLinkUI] Se suma la simulación M ${simulation.magnitude} (${simulation.latitude}, ${simulation.longitude}): van ${this.simulations.size} a la vez`);
      return;
    }

    this.engine.clearActiveEvent();
    this.engine.setCandidateEstimate(null);
    if (simulation.replay) {
      // Reproducción: el motor funciona igual que en vivo, con lo grabado; las estaciones empiezan en reposo
      this.engine.resetForReplay();
    } else {
      this.engine.setScenario(this.scenarioOfSimulation(simulation));
    }

    if (simulation.past && Array.isArray(history)) {
      // Cualquier carga del historial real en curso queda descartada
      this.historyRequestSequence++;
      this.historyEndpoint = null;
      this.historyStatus = 'ready';
      this.earthquakes = history;
      this.showLatestQuake();
      this.renderEarthquakeHistory();
    }

    this.simSwarm = null;
    if (this.activeStation) {
      this.swarm.clear();
      if (simulation.replay) this.requestSwarmTrace();
    }
    this.onSimulationChange?.(simulation);
    console.log(`[SeedLinkUI] Simulación M ${simulation.magnitude} (${simulation.latitude}, ${simulation.longitude}), ${simulation.depth} km, origen ${simulation.originTime}`);
  }

  /** Entra a las simulaciones que ya estaban en curso al conectarse */
  resumeSimulation(snapshot) {
    const items = simulationItems(snapshot);
    if (items.length === 0) return;
    // La primera trae el reloj y el historial; las demás se suman
    items.forEach((item, index) => {
      this.startSimulation(item.simulation, index === 0 ? snapshot.history : null, null, snapshot.virtualTime, { joined: index > 0 });
    });
    this.applyReplayStations(snapshot.stations);
    for (const item of items) {
      if (item.candidate) this.showSimulationCandidate(item.simulation.id, item.candidate, snapshot.virtualTime);
      if (item.event) {
        this.handleEarthquakeDetected(item.event);
        this.keepStationArrivals(item.event);
      }
    }
  }

  /**
   * Tras una reconexión, las simulaciones que ya se mostraban continúan: se ajusta el reloj y se aplica lo último
   * que vio la red, sin reiniciar los sismos, los pulsos ni lo que registraron las estaciones. Las que terminaron
   * mientras estaba desconectado se quitan y las que empezaron se suman
   */
  continueSimulation(snapshot) {
    const items = simulationItems(snapshot);
    if (!items.some((item) => this.isRunningSimulation(item.simulation.id))) return;
    for (const id of [...this.simulations.keys()]) {
      if (!items.some((item) => item.simulation.id === id)) this.endSimulation({ id });
    }
    if (Number.isFinite(snapshot.virtualTime)) setSimulationClock(this.simulation, snapshot.virtualTime);
    this.applyReplayStations(snapshot.stations);
    for (const item of items) {
      if (!this.isRunningSimulation(item.simulation.id)) {
        this.startSimulation(item.simulation, null, null, snapshot.virtualTime, { joined: true });
      }
      if (item.event) {
        this.handleEarthquakeDetected(item.event);
        this.keepStationArrivals(item.event);
      } else if (item.candidate) {
        this.showSimulationCandidate(item.simulation.id, item.candidate, snapshot.virtualTime);
      }
    }
  }

  /** Estado de las estaciones en la reproducción (al entrar o reconectarse a media reproducción) */
  applyReplayStations(stations) {
    if (!this.simulation?.replay || !Array.isArray(stations)) return;
    for (const st of stations) this.stations.set(st.code, st);
    this.engine.syncLiveStations(stations);
    this.renderSummaryCounters();
  }

  /** Posible sismo de una simulación. Con varias a la vez, el de una no borra el de otra: se ve el más reciente */
  showSimulationCandidate(simulationId, candidate, serverTime) {
    if (!this.simCandidates) this.simCandidates = new Map();
    this.simCandidates.delete(simulationId);
    if (candidate?.estimate) this.simCandidates.set(simulationId, { candidate, serverTime, receivedAt: Date.now() });
    this.refreshSimulationCandidate();
  }

  refreshSimulationCandidate() {
    let latest = null;
    for (const entry of this.simCandidates?.values() ?? []) latest = entry;
    if (!latest) {
      this.handleSeismicCandidate(null);
      return;
    }
    // La hora del servidor de ese mensaje más lo que ha pasado desde que llegó
    this.handleSeismicCandidate(latest.candidate, (latest.serverTime ?? latest.receivedAt) + (Date.now() - latest.receivedAt));
  }

  /**
   * Sale de las simulaciones (o solo de la de `id`). Con otras en curso, solo se quita su sismo; al salir de la
   * última: hora real, estaciones en vivo e historial real
   */
  endSimulation({ id = null, reloadHistory = true, cancelled = false } = {}) {
    const running = this.simulations;
    if (!running?.size) return;
    const ending = id ? [running.get(id)].filter(Boolean) : [...running.values()];
    if (ending.length === 0) return;
    const wasReplay = ending.some((simulation) => simulation.replay);
    const endingIds = new Set(ending.map((simulation) => simulation.id));
    for (const simulationId of endingIds) {
      running.delete(simulationId);
      this.simCandidates?.delete(simulationId);
    }
    const last = running.size === 0;
    if (last) {
      clearSimulationClock();
      this.engine.clearScenario();
    } else {
      for (const simulationId of endingIds) this.engine.removeScenario(simulationId);
    }
    for (const quake of [...(this.engine.state?.activeEvents ?? [])]) {
      // De una reproducción, todos sus sismos (llegan como reales); de una simulación, el de su escenario
      if (!wasReplay && !(quake.scenarioDriven && (last || endingIds.has(quake.id)))) continue;
      // Cancelada: su tarjeta queda en gris con "Cancelado", con la desconfirmación y el narrador
      if (cancelled) this.engine.dismissActiveEvent(quake.id);
      else this.engine.clearActiveEvent(quake.id);
    }
    if (!last) {
      // Las demás siguen con el mismo reloj
      setSimulationClock(this.simulation, monitorNow());
      this.refreshSimulationCandidate();
      this.onSimulationChange?.(this.simulation);
      console.log(`[SeedLinkUI] Terminó una simulación; ${running.size === 1 ? 'sigue 1' : `siguen ${running.size}`}.`);
      return;
    }
    this.engine.setCandidateEstimate(null);
    if (wasReplay) {
      // Las estaciones vuelven a reposo hasta que lleguen sus datos en vivo
      this.engine.resetForReplay();
      this.reloadStationsAndServers();
    }
    if (reloadHistory) this.loadEarthquakeHistory();

    this.simSwarm = null;
    if (this.activeStation) {
      this.swarm.clear();
      this.requestSwarmTrace();
    }
    this.onSimulationChange?.(null);
    console.log('[SeedLinkUI] Simulación terminada: regreso a la hora real.');
  }

  /**
   * Señal simulada de la estación abierta en el visor Swarm: ruido de fondo, la onda P y la S. Con varias
   * simulaciones a la vez, se suman las ondas de todos sus sismos
   */
  feedSimulatedSwarm() {
    const simulations = [...(this.simulations?.values() ?? [])].filter((item) => !item.replay);
    const station = this.activeStation;
    if (simulations.length === 0 || !station) return;
    const now = monitorNow();
    const code = (station.code || '').trim().toUpperCase();
    const isAm = station.network === 'AM';

    if (!this.simSwarm || this.simSwarm.code !== code) {
      const mapStation = this.engine.stations?.find((st) => st.code === station.code) ?? station;
      const noiseGal = isAm ? 0.02 : 0.004;
      this.simSwarm = {
        code,
        point: { code: mapStation.code, lat: mapStation.lat, lon: mapStation.lon, alt: mapStation.alt },
        // Llegadas de cada sismo simulado a la estación (se calculan una vez)
        arrivals: new Map(),
        sampleRate: isAm ? 100 : 40,
        noiseGal,
        threshold: isAm ? 6.8 : 2.1,
        // La ventana arranca llena de ruido de fondo, como una estación que ya venía transmitiendo
        lastMs: now - (SWARM_WINDOW_SEC + 5) * 1000,
        sta: noiseGal * 0.8,
        lta: noiseGal * 0.8,
        metricsAt: 0,
      };
      this.swarm.trace.clear();
      this.swarm.trace.channel = (station.primaryChannel || (isAm ? 'EHZ' : 'BHZ')).toUpperCase();
    }

    const feed = this.simSwarm;
    // Tras un salto del reloj solo se genera la ventana visible
    feed.lastMs = Math.max(feed.lastMs, now - (SWARM_WINDOW_SEC + 5) * 1000);
    if (now - feed.lastMs < 100) return;
    const stepMs = 1000 / feed.sampleRate;
    const count = Math.floor((now - feed.lastMs) / stepMs);
    const startMs = feed.lastMs + stepMs;
    const arrivalOf = (simulation) => {
      if (!feed.arrivals.has(simulation.id)) feed.arrivals.set(simulation.id, stationArrival(simulation, feed.point));
      return feed.arrivals.get(simulation.id);
    };
    // El ruido de fondo del sensor va una sola vez
    const accelGal = simulations.reduce((sum, simulation, index) => {
      const trace = synthTrace(arrivalOf(simulation), simulation.magnitude, code, (startMs - simulation.originMs) / 1000, feed.sampleRate, count, index === 0 ? feed.noiseGal : 0);
      return sum ? sum.map((value, i) => value + trace[i]) : trace;
    }, null);
    // STA/LTA de 1 s y 20 s sobre la amplitud, como el detector
    const staAlpha = 1 / feed.sampleRate;
    const ltaAlpha = 1 / (20 * feed.sampleRate);
    const staLta = accelGal.map((value) => {
      const amplitude = Math.abs(value);
      feed.sta += (amplitude - feed.sta) * staAlpha;
      feed.lta += (amplitude - feed.lta) * ltaAlpha;
      return Number((feed.sta / Math.max(1e-9, feed.lta)).toFixed(2));
    });
    feed.lastMs = startMs + (count - 1) * stepMs;
    this.swarm.trace.append({ startMs, sampleRate: feed.sampleRate, accelGal, staLta, thresholdRatio: feed.threshold });

    if (now - feed.metricsAt > 500) {
      feed.metricsAt = now;
      const lastSecond = this.swarm.trace.accelGal.slice(-feed.sampleRate);
      const pga = lastSecond.reduce((peak, value) => Math.max(peak, Math.abs(value)), 0);
      const ratio = staLta[staLta.length - 1];
      this.renderSwarmMetrics({ pga, intensity: this.engine.intensityOfPga(pga), ratio, triggered: ratio >= feed.threshold });
    }
  }

  renderSwarm() {
    const st = this.activeStation;
    const site = st.site || st.name || '';
    this.swarm.draw(t('seedlink.waitingLive', {
      code: `${st.network || 'AM'}.${st.code}`,
      site: site ? ` (${site})` : '',
      server: st.serverSource && st.serverSource !== '—' ? t('seedlink.fromServer', { server: st.serverSource }) : '',
    }), this.swarmPhases().flat());
  }

  // =========================================================================
  // GESTIÓN DEL HISTORIAL Y DETECCIÓN DE SISMOS (3 ETAPAS)
  // =========================================================================

  /**
   * Sismo internacional M7+ que el servidor tomó del USGS: entra al historial, el mapa del mundo va a su epicentro
   * (salvo que haya un sismo en curso aquí) y el narrador lo lee
   */
  handleInternationalEarthquake(event) {
    const lat = Number(event?.latitude ?? event?.lat);
    const lon = Number(event?.longitude ?? event?.lon);
    if (!event?.id || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
    const ev = { ...event, latitude: lat, longitude: lon, lat, lon, isInter: true, category: 'inter' };
    if (getHistorySource() !== 'ssn' && !this.earthquakes.some((e) => e.id === ev.id)) this.earthquakes.unshift(ev);
    if (!(this.engine.state.activeEvents?.length > 0)) {
      this.engine.setLastSavedEvent({ ...ev });
      this.engine.focusInternational(lat, lon);
      if (typeof window.switchSidebarTab === 'function') window.switchSidebarTab('intensities');
    }
    this.renderEarthquakeHistory(); // después de mostrarlo, para que se desmarque el que se había elegido
    this.engine.audioManager?.narrateInternational?.(ev);
  }

  handleEarthquakeDetected(event, initialElapsedMs = 0) {
    if (!event) return;

    // Evitar duplicados por ID, displayId o coincidencia espacio-temporal
    const evTime = event.timeEpoch || (event.detectedAt ? new Date(event.detectedAt).getTime() : (event.time ? new Date(event.time).getTime() : monitorNow()));
    const calculatedElapsedMs = Math.max(0, monitorNow() - evTime);
    const elapsedMs = initialElapsedMs > 0 ? initialElapsedMs : calculatedElapsedMs;

    const existingIndex = this.earthquakes.findIndex((e) => {
      if (e.id === event.id) return true;
      if (e.displayId && event.displayId && e.displayId === event.displayId) return true;
      const eTime = e.timeEpoch || (e.time ? new Date(e.time).getTime() : 0);
      const timeDiff = Math.abs(eTime - evTime);
      if (timeDiff < 30000 && e.latitude && e.longitude && event.latitude && event.longitude) {
        const dLat = (event.latitude - e.latitude) * Math.PI / 180;
        const dLon = (event.longitude - e.longitude) * Math.PI / 180;
        const a = Math.sin(dLat/2)**2 + Math.cos(e.latitude*Math.PI/180)*Math.cos(event.latitude*Math.PI/180)*Math.sin(dLon/2)**2;
        const distKm = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
        if (distKm < 150) return true;
      }
      return false;
    });

    if (existingIndex >= 0) {
      const prev = this.earthquakes[existingIndex];
      // El SSN publicó su información y el reporte preliminar del monitor pasa a ser el final ajustado
      const fromSsn = (e) => e?.confirmationBasis === 'SSN' && e.isLocked === true;
      const ssnUpdate = fromSsn(event) && !fromSsn(prev);
      if (ssnUpdate) this.engine.audioManager?.playSsnUpdate?.();
      this.earthquakes[existingIndex] = {
        ...prev,
        ...event,
        // El último reporte corrige la magnitud; un preliminar atrasado no cambia la del reporte final
        magnitude: prev.isLocked && !event.isLocked ? prev.magnitude : (event.magnitude || prev.magnitude),
        maxPga: Math.max(prev.maxPga || 0, event.maxPga || 0),
        // El reporte del SSN trae la intensidad de la tabla y reemplaza a la del preliminar
        maxIntensity: fromSsn(event) ? event.maxIntensity : Math.max(prev.maxIntensity || 1, event.maxIntensity || 1),
        stationCount: Math.max(prev.stationCount || 0, event.stationCount || 0),
        reportNumber: Math.max(prev.reportNumber || 1, event.reportNumber || 1),
      };
      // Al terminar ese sonido, el narrador lee la información del SSN
      if (ssnUpdate) this.engine.narrateSsnUpdate?.(this.earthquakes[existingIndex]);
      this.renderEarthquakeHistory();

      // Si el evento ya está activo en el motor, actualizar su estimación dinámica en tiempo real
      const targetIsActive = this.engine?.state?.activeEvents?.some((active) => active.id === event.id);
      if (targetIsActive) {
        this.engine.updateEventEstimation(event);
        if (event.status === 'CONFIRMED' || event.confirmed) {
          this.engine.confirmCurrentEvent(event);
        }
        this.engine.checkAndPlayModerateMeow?.(event);
        return;
      }
    } else {
      this.earthquakes.unshift(event);
      if (this.earthquakes.length > 50) this.earthquakes.pop();
      this.renderEarthquakeHistory();
    }

    // Si el evento ya concluyó su propagación (> 300 segundos desde su origen):
    if (elapsedMs >= 300000) {
      if (this.engine.state?.activeEvent && this.engine.state.activeEvent.id === event.id) {
        this.engine.clearActiveEvent();
      }
      return;
    }

    const isConfirmed = event.status === 'CONFIRMED' || Boolean(event.confirmed);

    // Si el evento recibido es una confirmación de un evento post-propagación:
    if (isConfirmed && this.engine.state.activeEvents?.some((active) => active.id === event.id)) {
      this.engine.confirmCurrentEvent(event);
      this.engine.checkAndPlayModerateMeow?.(event);
      // Encuadra toda la zona donde se siente (solo se mueve si cambió)
      if (!this.engine.frameActiveEvents?.({ onlyIfChanged: true })) this.engine.focusOnCoordinates(event.latitude, event.longitude, 1.4);
      if (typeof window.switchSidebarTab === 'function') {
        window.switchSidebarTab('activity');
      }
      return;
    }

    // Activar en el motor de mapa con el desfase temporal real
    this.engine.triggerEvent(event, elapsedMs);
    this.engine.checkAndPlayModerateMeow?.(event);
    // triggerEvent ya encuadró la zona donde se siente; un sismo viejo que solo se guardó se centra en su epicentro
    if (!this.engine.frameActiveEvents?.({ onlyIfChanged: true })) this.engine.focusOnCoordinates(event.latitude, event.longitude, 1.4);
    // deteccion.mp3 lo hace sonar el motor cuando el sismo se confirma (ya con el epicentro ubicado)

    // Conmutar rápidamente a la sección de Actividad si está en otra vista
    if (typeof window.switchSidebarTab === 'function') {
      window.switchSidebarTab('activity');
    }

    console.log(`[SeedLinkUI] Sismo desplegado: ID=${event.id}, Mag=${event.magnitude}, Loc=${event.location}, Status=${event.status || 'PRELIMINARY'}, Elapsed=${Math.round(elapsedMs/1000)}s`);
  }

  handleEarthquakeCancelled(msg) {
    const eventId = msg?.eventId || msg?.id;
    const displayId = msg?.displayId || '';
    const message = msg?.message || t('seedlink.cancelledDefault');

    console.log(`[SeedLinkUI] 🛑 SISMO CANCELADO: ID=${eventId} [${displayId}]. Reproduciendo desconfirmacion.mp3`);

    // 1. Descartar del motor de mapa y reproducir desconfirmacion.mp3. Si el sismo estaba en pantalla, su tarjeta se
    // queda en gris con "Cancelado" y no hace falta el aviso de abajo
    const shownAsCard = this.engine ? this.engine.dismissActiveEvent(eventId) > 0 : false;

    // 2. Retirar de la lista histórica si coincidía
    if (eventId) {
      const clean = String(eventId).toUpperCase();
      this.earthquakes = this.earthquakes.filter((e) => {
        const fullId = (e.id || '').toUpperCase();
        const dId = (e.displayId || '').toUpperCase();
        return fullId !== clean && dId !== clean && !fullId.includes(clean);
      });
      this.renderEarthquakeHistory();
    }

    // 3. Notificación sutil en pantalla
    if (!shownAsCard) this.showCancellationNotification(message, displayId);
  }

  showCancellationNotification(message, displayId) {
    const existing = document.getElementById('sismoCancelToast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.id = 'sismoCancelToast';
    toast.style.cssText = `
      position: fixed;
      bottom: calc(var(--nav-height, 0px) + 24px);
      left: 50%;
      transform: translateX(-50%);
      background: var(--panel-card);
      border: 1px solid rgba(245, 158, 11, 0.45);
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.6);
      color: #ffffff;
      padding: 10px 18px;
      border-radius: 8px;
      font-size: 1.3rem;
      display: flex;
      align-items: center;
      gap: 10px;
      z-index: 99999;
      pointer-events: none;
      transition: opacity 0.3s ease;
    `;
    toast.innerHTML = `
      <span style="display:inline-flex; align-items:center; justify-content:center; width:22px; height:22px; border-radius:50%; background:rgba(245, 158, 11, 0.2); color:#fbbf24; font-weight:bold; font-size: 1.2rem;">✕</span>
      <div>
        <strong style="color: #fbbf24;">${t('seedlink.discarded')}</strong>
        ${displayId ? `<span style="font-size: 1rem; color: var(--text-blue); margin-left: 6px;">#${displayId}</span>` : ''}
        <div style="font-size: 1.1rem; color: #d5e0f5; margin-top: 2px;">${message}</div>
      </div>
    `;
    document.body.appendChild(toast);

    setTimeout(() => {
      if (toast && toast.parentNode) {
        toast.style.transition = 'opacity 0.5s ease, transform 0.5s ease';
        toast.style.opacity = '0';
        toast.style.transform = 'translateX(-50%) translateY(10px)';
        setTimeout(() => toast.remove(), 500);
      }
    }, 4500);
  }

  saveEventToHistory(savedEv) {
    if (!savedEv) return;
    const evTime = savedEv.timeEpoch || (savedEv.time ? new Date(savedEv.time).getTime() : Date.now());
    const existingIndex = this.earthquakes.findIndex((e) => {
      if (e.id === savedEv.id) return true;
      if (e.displayId && savedEv.displayId && e.displayId === savedEv.displayId) return true;
      const eTime = e.timeEpoch || (e.time ? new Date(e.time).getTime() : 0);
      const timeDiff = Math.abs(eTime - evTime);
      if (timeDiff < 90000 && e.latitude && e.longitude && savedEv.lat && savedEv.lon) {
        const dLat = (savedEv.lat - e.latitude) * Math.PI / 180;
        const dLon = (savedEv.lon - e.longitude) * Math.PI / 180;
        const a = Math.sin(dLat/2)**2 + Math.cos(e.latitude*Math.PI/180)*Math.cos(savedEv.lat*Math.PI/180)*Math.sin(dLon/2)**2;
        const distKm = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
        if (distKm < 280) return true;
      }
      return false;
    });

    if (existingIndex >= 0) {
      const prev = this.earthquakes[existingIndex];
      this.earthquakes[existingIndex] = {
        ...prev,
        ...savedEv,
        // La magnitud del último reporte (la del reporte final, si ya llegó), no la mayor de los preliminares
        magnitude: prev.isLocked ? prev.magnitude : (savedEv.mag || savedEv.magnitude || prev.magnitude),
        maxPga: Math.max(prev.maxPga || 0, savedEv.maxPga || 0),
        maxIntensity: Math.max(prev.maxIntensity || 1, savedEv.maxIntensity || 1),
        saved: true,
      };
    } else {
      this.earthquakes.unshift({ ...savedEv, saved: true });
      if (this.earthquakes.length > 50) this.earthquakes.pop();
    }
    this.renderEarthquakeHistory();
  }

  /**
   * Detecta si el identificador de arranque del servidor ha cambiado y recarga el sitio
   */
  handleServerUpdate(newBootId, reason = 'actualización') {
    if (!newBootId || this.isReloadingDueToUpdate) return;

    if (!this.currentServerBootId) {
      this.currentServerBootId = newBootId;
      try {
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.setItem('sismosmex_server_boot_id', newBootId);
        }
      } catch (_) {}
      return;
    }

    if (this.currentServerBootId !== newBootId) {
      this.isReloadingDueToUpdate = true;
      console.log(`[SeedLinkUI] 🔄 Servidor actualizado detectado (ID previo: ${this.currentServerBootId}, nuevo: ${newBootId}, vía: ${reason}). Refrescando sitio...`);
      try {
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.setItem('sismosmex_server_boot_id', newBootId);
        }
      } catch (_) {}

      this.showUpdateReloadNotification(t('seedlink.updatingSite'));
      setTimeout(reloadForUpdate, RELOAD_NOTICE_MS);
    }
  }

  /**
   * Fuerza el refresco de este cliente por orden directa del servidor
   */
  forceClientReload(reason = 'servidor') {
    if (this.isReloadingDueToUpdate) return;
    this.isReloadingDueToUpdate = true;
    console.log(`[SeedLinkUI] 🔄 Orden de refresco recibida del servidor (${reason}). Actualizando sitio...`);
    this.showUpdateReloadNotification(t('seedlink.updatingSite'));
    setTimeout(reloadForUpdate, RELOAD_NOTICE_MS);
  }

  /**
   * Mensaje del comando info: se ve el tiempo que le queda (las dos horas son del reloj del servidor). Al publicarse lo
   * lee el narrador con la voz del idioma elegido; una sola pestaña lo lee
   */
  applyInfoMessage(message, serverTime, { narrate = false } = {}) {
    const remaining = Number(message?.expiresAt) - (Number.isFinite(serverTime) ? serverTime : Date.now());
    if (!message?.text || !(remaining > 0)) {
      hideInfoMessage('server');
      return;
    }
    showInfoMessage({
      key: 'server',
      id: message.id,
      text: message.text,
      background: message.background,
      foreground: message.foreground,
      durationMs: remaining,
    });
    if (narrate && this.engine?.audioManager?.narrator) {
      this.engine.audioManager.narratePhrase(message.text, { category: 'aviso', shareKey: `aviso:${message.id}`, shareWindowMs: 60000 });
    }
  }

  /** Aviso amarillo bajo el reloj antes de recargar la página */
  showUpdateReloadNotification(message) {
    showInfoMessage({ key: 'update', text: message });
  }

  renderEarthquakeHistory() {
    // Sincronizar el panel principal en reposo si no hay sismo en curso
    try {
      const hasActive = Boolean(this.engine?.state?.activeEvent || this.engine?.activeEvent);
      if (!hasActive && this.engine) {
        const snap = typeof this.engine.getStateSnapshot === 'function'
          ? this.engine.getStateSnapshot()
          : (typeof this.engine.getSnapshot === 'function' ? this.engine.getSnapshot() : null);
        if (snap) {
          if (typeof this.engine.onStateChange === 'function') {
            this.engine.onStateChange(snap);
          } else if (typeof this.engine.options?.onStateChange === 'function') {
            this.engine.options.onStateChange(snap);
          }
        }
      }
    } catch (_) {}

    const listEl = document.getElementById('historyList');
    if (!listEl) return;

    // El sismo elegido sigue marcado mientras otro no tome su lugar en la tarjeta de arriba
    if (this.engine?.state?.lastSavedEvent?.id !== this.pickedQuakeId) this.pickedQuakeId = null;

    const isEmpty = !this.earthquakes || this.earthquakes.length === 0;
    this.showHistoryLoading(isEmpty && this.historyStatus === 'loading');
    if (isEmpty) {
      listEl.innerHTML = `
        <div class="history-empty-state">
          <span style="font-size: 2rem; opacity: 0.6;">📡</span>
          <span>${t(this.historyStatus === 'failed' ? 'history.loadFailed' : 'sidebar.noEvents')}</span>
        </div>
      `;
      return;
    }

    // Orden cronológico descendente (más reciente primero); no muta this.earthquakes
    const eventEpoch = (e) => e.timeEpoch || Date.parse(e.time) || 0;
    const sortedEvents = [...this.earthquakes].sort((a, b) => eventEpoch(b) - eventEpoch(a));

    listEl.innerHTML = sortedEvents.map((ev) => historyItemHtml(ev, isInternational(ev), ev.id === this.pickedQuakeId)).join('');

    listEl.querySelectorAll('.history-card-item').forEach((item) => {
      item.addEventListener('click', () => {
        const id = item.getAttribute('data-eq-id');
        // Con cursor, la tarjeta del sismo elegido dice "Volver"; al tocarla en un teléfono, el mapa lo centra otra vez
        if (id === this.pickedQuakeId && hasCursor.matches) this.leaveHistoryQuake();
        else this.showHistoryQuake(id);
        listEl.querySelectorAll('.history-card-item').forEach((c) => c.classList.toggle('selected', c.getAttribute('data-eq-id') === this.pickedQuakeId));
      });
    });
  }

  /** Un sismo del historial en la tarjeta de arriba (Vista de Intensidades) y en el mapa */
  showHistoryQuake(id) {
    const ev = this.earthquakes.find((e) => e.id === id);
    if (!ev) return;
    this.engine.clearActiveEvent();
    this.engine.setLastSavedEvent({ ...ev, isManualClick: true });
    // Un sismo internacional se ve en el mapa del mundo, más de cerca
    if (isInternational(ev)) this.engine.focusInternational(ev.latitude || ev.lat, ev.longitude || ev.lon, 2.8);
    else this.engine.focusOnCoordinates(ev.latitude || ev.lat, ev.longitude || ev.lon, 1.4);
    if (typeof window.switchSidebarTab === 'function') window.switchSidebarTab('intensities');
    this.pickedQuakeId = id;
  }

  /** Deja el sismo elegido: vuelven el último y el mapa completo, o el sismo en curso si mientras tanto empezó uno */
  leaveHistoryQuake() {
    this.pickedQuakeId = null;
    this.showLatestQuake();
    if (!this.engine.frameActiveEvents()) this.engine.returnToDefaultView();
  }

  simulateSeismicDetection() {
    this.closeSeedlinkModal();
    console.log('[SeedLinkUI] Solicitando simulación de sismo al servidor...');
    fetch('/api/simulate-event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
      .then((r) => r.json())
      .then((data) => {
        if (data && data.ok && data.event) {
          this.handleEarthquakeDetected(data.event);
        } else {
          throw new Error(data?.error || 'Respuesta inválida');
        }
      })
      .catch((err) => {
        console.warn('[SeedLinkUI] Fallback local para simulación de sismo:', err);
        const fallbackEvent = {
          id: `eq-${Date.now()}`,
          time: new Date().toISOString(),
          latitude: 16.85,
          longitude: -99.90,
          magnitude: 6.6,
          depth: 15,
          location: 'Costa de Guerrero (Cerca de Acapulco)',
          maxIntensity: 6,
          stationCount: 9,
          source: t('seedlink.simDetection'),
        };
        this.handleEarthquakeDetected(fallbackEvent);
      });
  }

  showSismosMpNotification(data) {
    if (!data) return;
    const code = data.code || 'wawa';
    const message = data.message || t('seedlink.sismosmpDefault');
    const source = data.source || 'SismosMP';
    const timeStr = data.timeStr || new Date().toLocaleTimeString(getLocale());

    // 1. Mostrar en la consola del navegador
    console.log(
      `%c[SismosMP] 📡 SEÑAL RECIBIDA: ${code} %c${message} (${timeStr})`,
      'background: #0284c7; color: #ffffff; padding: 4px 8px; border-radius: 4px; font-weight: bold;',
      'background: #0f172a; color: #38bdf8; padding: 4px 8px; border-radius: 4px;'
    );

    // 2. Reproducir tono corto 'pip' si el audio está activo
    try {
      if (this.engine?.audioManager) {
        this.engine.audioManager.playPing();
      }
    } catch (_) {}

    // 3. Crear o reutilizar contenedor de notificaciones en el monitor
    let toastContainer = document.getElementById('sismosmpToastContainer');
    if (!toastContainer) {
      toastContainer = document.createElement('div');
      toastContainer.id = 'sismosmpToastContainer';
      toastContainer.style.cssText = `
        position: fixed;
        top: 65px;
        right: 20px;
        z-index: 99999;
        display: flex;
        flex-direction: column;
        gap: 10px;
        pointer-events: none;
      `;
      document.body.appendChild(toastContainer);
    }

    const toast = document.createElement('div');
    toast.style.cssText = `
      background: var(--panel-card);
      border: 1px solid var(--control);
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
      border-radius: 8px;
      padding: 10px 16px;
      display: flex;
      align-items: center;
      gap: 12px;
      color: #ffffff;
      font-size: 1.3rem;
      pointer-events: auto;
      animation: sismosmpSlideIn 0.3s cubic-bezier(0.16, 1, 0.3, 1) forwards;
      backdrop-filter: blur(8px);
      max-width: 420px;
    `;

    toast.innerHTML = `
      <div style="width: 32px; height: 32px; border-radius: 6px; background: var(--panel-head); display: flex; align-items: center; justify-content: center; font-size: 1.6rem; flex-shrink: 0;">
        📡
      </div>
      <div style="display: flex; flex-direction: column; gap: 2px;">
        <div style="display: flex; align-items: center; gap: 6px;">
          <span style="font-weight: 700; color: var(--map-icon); letter-spacing: 0.5px;">[SismosMP]</span>
          <span style="background: var(--control-on); color: #fff; font-size: 1rem; font-weight: 800; padding: 1px 6px; border-radius: 3px;">${code}</span>
          <span style="font-size: 1rem; color: var(--text-blue); margin-left: auto;">${timeStr}</span>
        </div>
        <div style="font-size: 1.2rem; font-weight: 500;">
          ${message}
        </div>
      </div>
    `;

    toastContainer.appendChild(toast);

    // Auto-eliminar después de 6 segundos con animación de salida
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(-10px)';
      toast.style.transition = 'all 0.4s ease';
      setTimeout(() => {
        if (toast.parentNode) {
          toast.parentNode.removeChild(toast);
        }
      }, 400);
    }, 6000);
  }
}
