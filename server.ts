/**
 * SERVIDOR DE PRODUCCIÓN HTTP Y WEBSOCKET (PORT 3000)
 */

import http from 'http';
import path from 'path';
import fs from 'fs';
import readline from 'readline';
import './src/server/load-env';
import express from 'express';
import compression from 'compression';
import { WebSocketServer } from 'ws';
import { SeedLinkService } from './src/server/seedlink/service';
import { handleSeedLinkApiRequest } from './src/server/seedlink/api-router';
import { formatMexicoTime, parseSimulationArgs, type SimulationRequest } from './src/server/seedlink/quake-simulation';
import { planTsunami } from './src/server/tsunami/tsunami-scenario';
import { catalogRequest, filterCatalog, parseCatalogNumber } from './src/server/seedlink/quake-catalog';
import { infoCommand } from './src/server/seedlink/info-messages';

// Un error inesperado se anota en el log en vez de tumbar el monitor (antes bastaba uno para reiniciarlo)
process.on('uncaughtException', (err) => {
  console.error('[Server] Error no atrapado (el servidor sigue):', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[Server] Promesa rechazada sin manejar (el servidor sigue):', reason);
});

const app = express();
const server = http.createServer(app);

// Respuestas comprimidas (gzip): la lista de estaciones pasa de ~250 KB a una fracción
app.use(compression());

// Inicializar servicio SeedLink
const seedLinkService = SeedLinkService.getInstance();

// Servidor WebSocket en /ws
// Mensajes comprimidos: el JSON de las estaciones se repite mucho y se reduce varias veces
const wss = new WebSocketServer({
  server,
  path: '/ws',
  perMessageDeflate: {
    zlibDeflateOptions: { level: 6 },
    threshold: 256,
  },
});
seedLinkService.attachWebSocketServer(wss);

// Middleware para API SeedLink
app.use((req, res, next) => {
  if (handleSeedLinkApiRequest(req, res)) {
    return;
  }
  next();
});

// Servir archivos estáticos únicamente de dist y public (evitando exponer process.cwd() con fuentes o .env)
const distPath = path.join(process.cwd(), 'dist');
const publicPath = path.join(process.cwd(), 'public');
const designMapPath = path.join(process.cwd(), 'desing', 'map');
app.use(express.static(distPath));
app.use(express.static(publicPath));
// El bundle de producción carga las capas GeoJSON del mapa mediante fetch.
// Exponer únicamente ese directorio evita publicar el resto de las fuentes.
app.use('/desing/map', express.static(designMapPath));

// Fallback SPA
app.get('/{*splat}', (req, res) => {
  const indexHtml = path.join(distPath, 'index.html');
  res.sendFile(indexHtml, (err) => {
    if (err) {
      res.sendFile(path.join(process.cwd(), 'index.html'));
    }
  });
});

const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`[Server] Monitor Sísmico escuchando en http://0.0.0.0:${PORT}`);
  console.log(`[Server] WebSocket activo en ws://0.0.0.0:${PORT}/ws`);
  console.log(`[Server] Identificador de Arranque: ${seedLinkService.serverBootId}`);
  console.log(`===================================================================`);
  console.log(`⚡ CONSOLA DE COMANDOS DEL SERVIDOR SÍSMICO ACTIVA:`);
  console.log(`   * cancel [ID]     -> Cancela sismo activo y emite desconfirmacion.mp3`);
  console.log(`   * list / sismos   -> Muestra sismos en curso con sus IDs`);
  console.log(`   * sim ...         -> Simula un sismo real (ej: sim 6.8 16.85 -99.90 20 2017-09-19 13:14:40)`);
  console.log(`                        Varios a la vez: cada sim sin fecha se suma (hasta 5). sim muestra las que corren`);
  console.log(`   * sim stop [n]    -> Termina todas las simulaciones, o solo la número n (cancel <código> la cancela)`);
  console.log(`   * tsunami ...     -> Simula un sismo en el mar con su tsunami (ej: tsunami 8.2 14.761 -94.103 45.9)`);
  console.log(`   * sim lista       -> Sismos severos desde 2010 para simularlos (sim #12)`);
  console.log(`   * replay          -> Sismos reales grabados para reproducirlos tal como pasaron (replay 1)`);
  console.log(`   * alerta [stop]   -> Dispara o detiene la Alerta Sísmica`);
  console.log(`   * whatsapp        -> Reportes de sismos en grupos de WhatsApp`);
  console.log(`   * discord         -> Reportes de sismos en un canal de Discord`);
  console.log(`   * help / ayuda    -> Muestra la lista de comandos`);
  console.log(`===================================================================`);
  seedLinkService.whatsapp.start(() => seedLinkService.getDetector().getEarthquakeHistory());
  seedLinkService.discord.start();
});

/** Inicia una simulación (comandos sim y tsunami) y explica en la consola cómo sigue */
function startSimulation(request: SimulationRequest): void {
  const joins = seedLinkService.simulation.joinsRunning(request);
  if (request.originMs !== null && !joins) {
    console.log(`\n[Terminal CLI] Cargando el historial del ${formatMexicoTime(request.originMs)} (hora de México)...`);
  }
  void seedLinkService.simulation.start(request).then((info) => {
    if (!info) return;
    if (joins) {
      const count = seedLinkService.simulation.list().length;
      console.log(`[Terminal CLI] Se suma a las que ya corren (simulación ${info.number}, código ${info.code}): van ${count} a la vez. sim stop las termina todas; sim stop ${info.number}, solo esta.`);
      return;
    }
    console.log(info.past
      ? `[Terminal CLI] Los monitores arrancan 15 s antes del sismo, con el reloj y el historial de esa fecha. Para terminar: sim stop`
      : `[Terminal CLI] El sismo ocurre en 2 s. Para terminar: sim stop`);
    if (info.tsunami) console.log(`[Terminal CLI] Este sismo genera un tsunami: la simulación sigue con su alerta hasta que se cancela.`);
  }).catch((err) => console.warn(`[Terminal CLI] No se pudo iniciar la simulación: ${err.message}`));
}

/** Las simulaciones que corren a la vez, con su número y el código de su sismo */
function printSimulations(): void {
  const list = seedLinkService.simulation.list();
  if (list.length === 0) return;
  console.log(`\n[Terminal CLI] Simulaciones en curso: ${list.length}`);
  for (const info of list) {
    const kind = info.replay ? 'reproducción' : info.tsunami ? 'con tsunami' : 'simulación';
    console.log(`   ${info.number}. Código: [${info.code}] | M ${info.magnitude} | ${info.location} | ${info.depth} km | ${formatMexicoTime(info.originMs)} | ${kind}`);
  }
  console.log(`   💡 sim stop termina todas; sim stop <número>, solo una. cancel <código> la cancela como un sismo real.`);
}

/** Lista numerada de los sismos severos desde 2010 (con filtro opcional: año, lugar o "tsunami") */
async function printCatalog(filter: string): Promise<void> {
  const quakes = filterCatalog(await seedLinkService.catalog.list(), filter);
  if (quakes.length === 0) {
    console.log(`[Terminal CLI] Ningún sismo del catálogo coincide con "${filter}".`);
    return;
  }
  console.log(`\n[Terminal CLI] Sismos severos desde 2010 (M 6.5 o más, USGS)${filter ? ` que coinciden con "${filter}"` : ''}:`);
  for (const quake of quakes) {
    const tag = quake.tsunami ? '  · con tsunami' : '';
    console.log(`  #${String(quake.n).padEnd(3)} ${formatMexicoTime(quake.originMs)}  M ${quake.magnitude.toFixed(1)}  ${String(Math.round(quake.depth)).padStart(3)} km  ${quake.place}${tag}`);
  }
  console.log(`   Para simular uno escribe: sim #<número> (ej: sim #${quakes[quakes.length - 1].n}). Filtra con: sim lista 2017, sim lista chiapas, sim lista tsunami`);
}

/** Simula un sismo del catálogo a su fecha y hora (con su tsunami si lo genera) */
async function startFromCatalog(number: number, requireTsunami: boolean): Promise<void> {
  const quake = await seedLinkService.catalog.get(number);
  if (!quake) {
    console.log(`[Terminal CLI] No hay un sismo #${number} en el catálogo. Escribe: sim lista`);
    return;
  }
  if (requireTsunami && !quake.tsunami) {
    console.log(`[Terminal CLI] El sismo #${number} no generaría un tsunami. Para simularlo de todos modos: sim #${number}`);
    return;
  }
  console.log(`\n[Terminal CLI] Simulando #${number}: M ${quake.magnitude.toFixed(1)}, ${quake.place}, ${formatMexicoTime(quake.originMs)} hora de México${quake.tsunami ? ', con su tsunami' : ''}.`);
  startSimulation(catalogRequest(quake));
}

/** Sismos reales grabados, el más reciente primero */
async function printRecordings(): Promise<void> {
  const list = await seedLinkService.recordings.list();
  if (list.length === 0) {
    console.log(`[Terminal CLI] Todavía no hay sismos grabados: se graban solos cuando el monitor detecta y confirma uno (M 3 o más).`);
    return;
  }
  console.log(`\n[Terminal CLI] Sismos reales grabados (el más reciente primero):`);
  list.forEach((item, index) => {
    const size = item.sizeBytes ? `  ${Math.round(item.sizeBytes / 1024)} KB` : '';
    console.log(`  ${String(index + 1).padStart(2)}. ${formatMexicoTime(item.originMs)}  M ${item.magnitude.toFixed(1)}  ${String(Math.round(item.depth)).padStart(3)} km  ${item.location}  (${item.displayId ?? item.id})${size}`);
  });
  console.log(`   Para reproducir uno escribe: replay <número> (ej: replay 1). Para terminar: replay stop`);
}

/** Reproduce un sismo grabado tal como pasó */
async function startRecordingReplay(key: string): Promise<void> {
  const summary = await seedLinkService.recordings.find(key);
  if (!summary) {
    console.log(`[Terminal CLI] No hay una grabación "${key}". Escribe: replay lista`);
    return;
  }
  const recording = await seedLinkService.recordings.load(summary.id);
  if (!recording) {
    console.log(`[Terminal CLI] No se pudo leer la grabación ${summary.id}.`);
    return;
  }
  console.log(`\n[Terminal CLI] Cargando el historial del ${formatMexicoTime(summary.originMs)} (hora de México)...`);
  const info = await seedLinkService.simulation.startReplay(recording);
  if (info) console.log(`[Terminal CLI] Los monitores arrancan 15 s antes del sismo y reciben lo mismo que cuando ocurrió. Para terminar: replay stop`);
}

// Inicializar interfaz de línea de comandos (Terminal CLI)
try {
  if (process.stdin.isTTY || process.env.NODE_ENV !== 'test') {
    const isTerminal = Boolean(process.stdin.isTTY && process.stdout.isTTY);
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: isTerminal,
      prompt: '> ',
    });

    if (isTerminal) {
      // Los mensajes del servidor salen arriba de lo que se está escribiendo, sin cortarlo
      let closed = false;
      rl.on('close', () => { closed = true; });
      for (const level of ['log', 'info', 'warn', 'error'] as const) {
        const print = console[level].bind(console);
        console[level] = (...args: unknown[]) => {
          if (closed) return print(...args);
          readline.cursorTo(process.stdout, 0);
          readline.clearLine(process.stdout, 0);
          print(...args);
          rl.prompt(true);
        };
      }
      rl.on('SIGINT', () => handleServerShutdown('SIGINT'));
    }

    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;

      const [command, ...args] = trimmed.split(/\s+/);
      const cmd = command.toLowerCase();
      const argStr = args.join(' ');

      switch (cmd) {
        case 'cancel':
        case 'cancelar':
        case 'descartar': {
          const targetId = argStr.trim() || undefined;
          // Las simulaciones se cancelan como un sismo real: su sismo queda en los monitores como cancelado y no se
          // toca nada más. Sin código, todas; con el código de su sismo (o su número), solo esa
          if (seedLinkService.simulation.cancel(targetId) > 0) break;
          console.log(`\n[Terminal CLI] 🛑 Ejecutando cancelación de sismo${targetId ? ` [${targetId}]` : ' activo'}...`);
          const result = seedLinkService.cancelActiveEarthquake(targetId);
          console.log(`[Terminal CLI] 🔔 Resultado: ${result.message}`);
          console.log(`[Terminal CLI] 🔊 Tono 'desconfirmacion.mp3' transmitido a todos los clientes web.`);
          break;
        }

        case 'list':
        case 'sismos':
        case 'activos':
        case 'status': {
          const active = seedLinkService.getActiveEarthquakes();
          console.log(`\n[Terminal CLI] 📋 Sismos Activos en este momento: ${active.length}`);
          if (active.length === 0) {
            console.log(`   (No hay sismos en curso en este momento)`);
          } else {
            active.forEach((ev, i) => {
              console.log(
                `   ${i + 1}. ID: ${ev.id} | Código: [${ev.displayId}] | M ${ev.magnitude} | ${ev.location} | Prof: ${ev.depth} km | Estado: ${ev.status} | Hace ${ev.elapsedSec}s`
              );
            });
            console.log(`   💡 Para cancelar uno escribe: cancel <ID> (ejemplo: cancel ${active[0].displayId})`);
          }
          printSimulations();
          break;
        }

        case 'sim':
        case 'simular': {
          if (/^(stop|detener|parar|fin|terminar)$/i.test(args[0] || '')) {
            // "sim stop" termina todas; "sim stop 2" (o con el código de su sismo), solo esa
            const key = args.slice(1).join(' ');
            const target = key ? seedLinkService.simulation.find(key) : null;
            if (key && !target) console.log(`[Terminal CLI] No hay una simulación "${key}" en curso. Escribe sim para ver las que corren.`);
            else if (!seedLinkService.simulation.stop('stopped', target?.id)) console.log(`[Terminal CLI] No hay ninguna simulación en curso.`);
            break;
          }
          if (!args[0] && seedLinkService.simulation.list().length > 0) {
            printSimulations();
            break;
          }
          if (/^(lista|list|catalogo|catálogo|sismos)$/i.test(args[0] || '')) {
            void printCatalog(args.slice(1).join(' '));
            break;
          }
          const number = parseCatalogNumber(args[0]);
          if (number !== null) {
            void startFromCatalog(number, false);
            break;
          }
          const parsed = parseSimulationArgs(args);
          if (!parsed.ok) {
            console.log(`[Terminal CLI] ${parsed.error}`);
            console.log(`   Uso: sim <magnitud> [latitud longitud] [profundidad km] [fecha hora]`);
            console.log(`   Ej.: sim 6.8 16.85 -99.90 20                          (ahora mismo)`);
            console.log(`        sim 7.1 18.40 -98.72 57 2017-09-19 13:14:40   (fecha pasada, hora de México)`);
            console.log(`        sim lista            (sismos severos desde 2010)   sim #12   (simula el número 12)`);
            break;
          }
          startSimulation(parsed.request);
          break;
        }

        case 'replay':
        case 'reproducir':
        case 'repetir': {
          if (/^(stop|detener|parar|fin|terminar)$/i.test(args[0] || '')) {
            const replay = seedLinkService.simulation.list().find((info) => info.replay);
            if (!replay || !seedLinkService.simulation.stop('stopped', replay.id)) console.log(`[Terminal CLI] No hay ninguna reproducción en curso.`);
            break;
          }
          if (!args[0] || /^(lista|list)$/i.test(args[0])) {
            void printRecordings();
            break;
          }
          void startRecordingReplay(args.join(' '));
          break;
        }

        case 'alerta':
        case 'sas':
        case 'alerta-sismica': {
          if (args[0] && args[0].toLowerCase() === 'stop') {
            console.log(`\n[Terminal CLI] 🛑 Deteniendo Alerta Sísmica...`);
            seedLinkService.broadcastSeismicAlert(0);
            console.log(`[Terminal CLI] ✅ Alerta detenida en todos los monitores.`);
          } else {
            const duracion = parseInt(args[0], 10) || 45;
            console.log(`\n[Terminal CLI] 🚨 Emitiendo Alerta Sísmica (${duracion}s) con wawa-wawa.mp3...`);
            seedLinkService.broadcastSeismicAlert(duracion);
            console.log(`[Terminal CLI] ✅ Alerta emitida exitosamente.`);
          }
          break;
        }

        case 'info':
        case 'aviso': {
          // Mensaje bajo el reloj de los monitores, que el narrador lee: info <mensaje> [duración] [color]
          console.log(`\n[Terminal CLI] ${infoCommand(args, seedLinkService.info)}`);
          break;
        }

        case 'tsunami': {
          if (args[0]?.toLowerCase() === 'stop') {
            seedLinkService.tsunami.stopDrill();
            for (const info of seedLinkService.simulation.list()) {
              if (info.tsunami) seedLinkService.simulation.stop('stopped', info.id);
            }
            console.log(`\n[Terminal CLI] Simulacro de tsunami terminado.`);
          } else if (args.length === 0) {
            seedLinkService.tsunami.startDrill();
            console.log(`\n[Terminal CLI] Simulacro de tsunami en todos los monitores. Termina con: tsunami stop`);
          } else if (/^(lista|list|catalogo|catálogo|sismos)$/i.test(args[0])) {
            void printCatalog(['tsunami', ...args.slice(1)].join(' '));
          } else if (parseCatalogNumber(args[0]) !== null) {
            void startFromCatalog(parseCatalogNumber(args[0])!, true);
          } else {
            // Simulación de un sismo en el mar con su tsunami: los mismos datos que sim
            const parsed = parseSimulationArgs(args);
            if (!parsed.ok) {
              console.log(`[Terminal CLI] ${parsed.error}`);
              console.log(`   Uso: tsunami <magnitud> <latitud longitud> [profundidad km] [fecha hora]`);
              console.log(`   Ej.: tsunami 8.2 14.761 -94.103 45.9 2017-09-07 23:49:18`);
              break;
            }
            const { request } = parsed;
            const check = planTsunami({ ...request, id: 'revision', originMs: request.originMs ?? Date.now(), place: '' });
            if ('reason' in check) {
              console.log(`[Terminal CLI] Ese sismo no generaría un tsunami: ${check.reason}. Para simularlo de todos modos: sim ${args.join(' ')}`);
              break;
            }
            startSimulation(request);
          }
          break;
        }

        case 'whatsapp':
        case 'wa': {
          void seedLinkService.whatsapp.command(args, seedLinkService.getDetector().getEarthquakeHistory());
          break;
        }

        case 'discord': {
          void seedLinkService.discord.command(args, seedLinkService.getDetector().getEarthquakeHistory())
            .then((answer) => console.log(`\n[Discord] ${answer.replace(/^Discord: /, '')}`));
          break;
        }

        case 'narrar':
        case 'voz':
        case 'speak': {
          const phrase = argStr.trim() || 'Aviso de alerta sísmica. Zonas en prevención: Guerrero, Michoacán y Valle de México.';
          console.log(`\n[Terminal CLI] 🗣️ Transmitiendo locución de prueba al narrador de los monitores: "${phrase}"`);
          seedLinkService.broadcastWebSocket({
            type: 'narrator_speak',
            text: phrase,
          });
          break;
        }

        case 'clear':
        case 'cls': {
          console.clear();
          break;
        }

        case 'help':
        case 'ayuda':
        case '?': {
          console.log(`\n================== COMANDOS DE CONSOLA DISPONIBLES ==================`);
          console.log(`  cancel [ID]         - Cancela el sismo activo (o por ID) y reproduce desconfirmacion.mp3`);
          console.log(`  list / sismos       - Lista los sismos en curso con sus IDs y tiempo transcurrido`);
          console.log(`  sim <mag> [lat lon] [prof] [fecha hora] - Simula un sismo real en todos los monitores`);
          console.log(`                        ej: sim 7.1 18.40 -98.72 57 2017-09-19 13:14:40`);
          console.log(`  sim lista [filtro]  - Sismos severos desde 2010 (filtra por año, lugar o tsunami)`);
          console.log(`  sim #12             - Simula el sismo 12 de la lista, a su fecha y hora`);
          console.log(`  sim stop            - Termina la simulación`);
          console.log(`  alerta [duracion]   - Emite la Alerta Sísmica`);
          console.log(`  alerta stop         - Detiene la Alerta Sísmica`);
          console.log(`  info <mensaje> [duración] [color] - Mensaje bajo el reloj de los monitores, leído por el narrador`);
          console.log(`                        ej: info Mantenimiento a las 10 pm 5m azul   (info stop lo quita)`);
          console.log(`  tsunami [stop]      - Inicia o termina un simulacro de tsunami (boletines reales de 2026)`);
          console.log(`  tsunami <mag> <lat lon> [prof] [fecha hora] - Simula un sismo en el mar con su tsunami`);
          console.log(`  tsunami lista       - Sismos severos desde 2010 que generarían un tsunami (tsunami #12)`);
          console.log(`  replay [lista]      - Sismos reales grabados (se graban solos al detectarse)`);
          console.log(`  replay 1            - Reproduce el sismo grabado 1 tal como pasó; replay stop lo termina`);
          console.log(`  whatsapp            - Estado y comandos de los reportes de WhatsApp`);
          console.log(`  discord             - Estado y comandos de los reportes de Discord`);
          console.log(`  narrar [frase]      - Emite locución robótica del narrador sísmico`);
          console.log(`  clear               - Limpia la pantalla de la consola`);
          console.log(`=====================================================================`);
          break;
        }

        default: {
          console.log(`[Terminal CLI] Comando desconocido: "${trimmed}". Escribe "help" o "ayuda" para ver la lista.`);
        }
      }
    });
  }
} catch (e) {
  console.warn('[Server] No se pudo inicializar terminal interactiva:', e);
}

// Notificar a todos los clientes web para que se refresquen cuando el servidor se actualice o reinicie
const handleServerShutdown = (signal: string) => {
  console.log(`[Server] Señal recibida: ${signal}. Notificando a todos los clientes para refresco automático...`);
  try {
    seedLinkService.flushNoiseProfiles();
  } catch (_) {}
  try {
    seedLinkService.broadcastClientReload(`server_shutdown_${signal}`);
  } catch (_) {}
  // Sin esto el proceso seguiría vivo en segundo plano; la espera deja salir el aviso a los clientes
  setTimeout(() => process.exit(0), 500);
};

process.on('SIGTERM', () => handleServerShutdown('SIGTERM'));
process.on('SIGINT', () => handleServerShutdown('SIGINT'));
