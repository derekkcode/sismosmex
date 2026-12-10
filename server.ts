/**
 * SERVIDOR DE PRODUCCIÓN HTTP Y WEBSOCKET (PORT 3000)
 */

import http from 'http';
import path from 'path';
import fs from 'fs';
import readline from 'readline';
import './src/server/load-env';
import express from 'express';
import { WebSocketServer } from 'ws';
import { SeedLinkService } from './src/server/seedlink/service';
import { handleSeedLinkApiRequest } from './src/server/seedlink/api-router';
import { formatMexicoTime, parseSimulationArgs, type SimulationRequest } from './src/server/seedlink/quake-simulation';
import { planTsunami } from './src/server/tsunami/tsunami-scenario';

const app = express();
const server = http.createServer(app);

// Inicializar servicio SeedLink
const seedLinkService = SeedLinkService.getInstance();

// Servidor WebSocket en /ws
const wss = new WebSocketServer({ server, path: '/ws' });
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
  console.log(`   * tsunami ...     -> Simula un sismo en el mar con su tsunami (ej: tsunami 8.2 14.761 -94.103 45.9)`);
  console.log(`   * alerta [stop]   -> Dispara o detiene la Alerta Sísmica`);
  console.log(`   * whatsapp        -> Reportes de sismos en grupos de WhatsApp`);
  console.log(`   * help / ayuda    -> Muestra la lista de comandos`);
  console.log(`===================================================================`);
  seedLinkService.whatsapp.start(() => seedLinkService.getDetector().getEarthquakeHistory());
});

/** Inicia una simulación (comandos sim y tsunami) y explica en la consola cómo sigue */
function startSimulation(request: SimulationRequest): void {
  if (request.originMs !== null) {
    console.log(`\n[Terminal CLI] Cargando el historial del ${formatMexicoTime(request.originMs)} (hora de México)...`);
  }
  void seedLinkService.simulation.start(request).then((info) => {
    if (!info) return;
    console.log(info.past
      ? `[Terminal CLI] Los monitores arrancan 15 s antes del sismo, con el reloj y el historial de esa fecha. Para terminar: sim stop`
      : `[Terminal CLI] El sismo ocurre en 2 s. Para terminar: sim stop`);
    if (info.tsunami) console.log(`[Terminal CLI] Este sismo genera un tsunami: la simulación sigue con su alerta hasta que se cancela.`);
  }).catch((err) => console.warn(`[Terminal CLI] No se pudo iniciar la simulación: ${err.message}`));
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
          seedLinkService.simulation.stop();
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
          break;
        }

        case 'sim':
        case 'simular': {
          if (/^(stop|detener|parar|fin|terminar)$/i.test(args[0] || '')) {
            if (!seedLinkService.simulation.stop()) console.log(`[Terminal CLI] No hay ninguna simulación en curso.`);
            break;
          }
          const parsed = parseSimulationArgs(args);
          if (!parsed.ok) {
            console.log(`[Terminal CLI] ${parsed.error}`);
            console.log(`   Uso: sim <magnitud> [latitud longitud] [profundidad km] [fecha hora]`);
            console.log(`   Ej.: sim 6.8 16.85 -99.90 20                          (ahora mismo)`);
            console.log(`        sim 7.1 18.40 -98.72 57 2017-09-19 13:14:40   (fecha pasada, hora de México)`);
            break;
          }
          startSimulation(parsed.request);
          break;
        }

        case 'alerta':
        case 'sas':
        case 'alerta-sismica': {
          if (args[0] && args[0].toLowerCase() === 'stop') {
            console.log(`\n[Terminal CLI] 🛑 Deteniendo Alerta Sísmica...`);
            seedLinkService.broadcastWebSocket({ type: 'stop_alerta_sismica' });
            console.log(`[Terminal CLI] ✅ Alerta detenida en todos los monitores.`);
          } else {
            const duracion = parseInt(args[0], 10) || 45;
            console.log(`\n[Terminal CLI] 🚨 Emitiendo Alerta Sísmica (${duracion}s)...`);
            seedLinkService.broadcastWebSocket({
              type: 'trigger_alerta_sismica',
              duracion,
              tipo: 'ALERTA SISMICA',
              nivel: 'SEVERA',
              estados: 'all',
            });
            console.log(`[Terminal CLI] ✅ Alerta emitida exitosamente.`);
          }
          break;
        }

        case 'tsunami': {
          if (args[0]?.toLowerCase() === 'stop') {
            seedLinkService.tsunami.stopDrill();
            if (seedLinkService.simulation.info?.tsunami) seedLinkService.simulation.stop();
            console.log(`\n[Terminal CLI] Simulacro de tsunami terminado.`);
          } else if (args.length === 0) {
            seedLinkService.tsunami.startDrill();
            console.log(`\n[Terminal CLI] Simulacro de tsunami en todos los monitores. Termina con: tsunami stop`);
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
          console.log(`  sim stop            - Termina la simulación`);
          console.log(`  alerta [duracion]   - Emite la Alerta Sísmica`);
          console.log(`  alerta stop         - Detiene la Alerta Sísmica`);
          console.log(`  tsunami [stop]      - Inicia o termina un simulacro de tsunami (boletines reales de 2026)`);
          console.log(`  tsunami <mag> <lat lon> [prof] [fecha hora] - Simula un sismo en el mar con su tsunami`);
          console.log(`  whatsapp            - Estado y comandos de los reportes de WhatsApp`);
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
