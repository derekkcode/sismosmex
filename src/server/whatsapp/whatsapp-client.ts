/**
 * CONEXIÓN CON WHATSAPP COMO DISPOSITIVO VINCULADO (EL MISMO MECANISMO DE WHATSAPP WEB)
 *
 * La sesión vinculada equivale a una contraseña: se guarda fuera del proyecto, y el código QR solo se muestra en la
 * consola del servidor, nunca por la red. No se leen ni se guardan los mensajes que recibe el número.
 */

import fs from 'fs';
import path from 'path';
import type { proto, WASocket } from 'baileys';
// @ts-expect-error no incluye tipos
import qrcode from 'qrcode-terminal';
import type { OutgoingMessage } from './quake-reporter';

const MAX_RECONNECT_MS = 60_000;
const MAX_RESENDABLE = 50;

const silentLogger: any = { level: 'silent', child: () => silentLogger };
for (const level of ['trace', 'debug', 'info', 'warn', 'error']) silentLogger[level] = () => {};

export type WhatsAppStatus = 'sin vincular' | 'conectando' | 'esperando el código QR' | 'conectado' | 'desconectado';

export interface WhatsAppGroup {
  id: string;
  name: string;
  members: number;
}

export class WhatsAppClient {
  status: WhatsAppStatus;
  private socket: WASocket | null = null;
  private attempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  // Mensajes enviados que algún teléfono del grupo puede volver a pedir si no logró descifrarlos
  private readonly resendable = new Map<string, proto.IMessage>();

  constructor(private readonly sessionDir: string, private readonly isReportGroup: (jid: string) => boolean, private readonly onOpen: () => void) {
    this.status = this.isLinked ? 'desconectado' : 'sin vincular';
  }

  get isLinked(): boolean {
    try {
      return Boolean(JSON.parse(fs.readFileSync(path.join(this.sessionDir, 'creds.json'), 'utf8')).me?.id);
    } catch {
      return false;
    }
  }

  async connect(): Promise<void> {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.closeSocket();
    this.status = 'conectando';

    const { Browsers, default: makeWASocket, makeCacheableSignalKeyStore, useMultiFileAuthState } = await import('baileys');
    fs.mkdirSync(this.sessionDir, { recursive: true });
    const { state, saveCreds } = await useMultiFileAuthState(this.sessionDir);
    const socket = makeWASocket({
      auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, silentLogger) },
      logger: silentLogger,
      browser: Browsers.appropriate('Chrome'),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false,
      // Los demás grupos, estados y canales del número no interesan
      shouldIgnoreJid: (jid) => /@(g\.us|broadcast|newsletter)$/.test(jid) && !this.isReportGroup(jid),
      getMessage: async ({ id }) => this.resendable.get(id ?? ''),
    });
    this.socket = socket;
    socket.ev.on('creds.update', saveCreds);
    socket.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
      if (this.socket !== socket) return;
      if (qr) this.showQr(qr);
      if (connection === 'open') {
        this.attempts = 0;
        this.status = 'conectado';
        console.log('[WhatsApp] Conectado.');
        this.onOpen();
      }
      if (connection === 'close') this.handleClose((lastDisconnect?.error as any)?.output?.statusCode);
    });
  }

  /** Cierra la sesión en WhatsApp y la borra de esta computadora */
  async unlink(): Promise<void> {
    if (this.status === 'conectado') await this.socket?.logout().catch(() => {});
    this.forgetSession();
  }

  async groups(): Promise<WhatsAppGroup[]> {
    const groups = Object.values(await this.connectedSocket().groupFetchAllParticipating());
    return groups
      .map(({ id, subject, size, participants }) => ({ id, name: subject, members: size ?? participants.length }))
      .sort((a, b) => a.name.localeCompare(b.name, 'es'));
  }

  async send(jid: string, { text, picture }: OutgoingMessage): Promise<void> {
    const socket = this.connectedSocket();
    const sent = await socket.sendMessage(jid, picture
      ? { image: picture.image, caption: text, mimetype: 'image/jpeg', jpegThumbnail: picture.thumbnail.toString('base64'), width: picture.size, height: picture.size }
      : { text });
    if (!sent?.key.id || !sent.message) return;
    this.resendable.set(sent.key.id, sent.message);
    if (this.resendable.size > MAX_RESENDABLE) this.resendable.delete(this.resendable.keys().next().value!);
  }

  /** El chat del número vinculado consigo mismo, para las pruebas */
  async ownChat(): Promise<string> {
    const { jidNormalizedUser } = await import('baileys');
    return jidNormalizedUser(this.connectedSocket().user!.id);
  }

  private connectedSocket(): WASocket {
    if (!this.socket || this.status !== 'conectado') throw new Error('WhatsApp no está conectado.');
    return this.socket;
  }

  private showQr(qr: string): void {
    this.status = 'esperando el código QR';
    qrcode.generate(qr, { small: true }, (code: string) => {
      console.log(`\n${code}\n[WhatsApp] En el teléfono: WhatsApp > Dispositivos vinculados > Vincular un dispositivo, y escanea este código.`);
    });
  }

  private handleClose(reason: number | undefined): void {
    const wasLinked = this.isLinked;
    this.closeSocket();
    this.status = wasLinked ? 'desconectado' : 'sin vincular';
    // Códigos de DisconnectReason de Baileys
    if (reason === 401 || reason === 403) {
      this.forgetSession();
      console.warn('[WhatsApp] WhatsApp cerró la sesión de este número. Para vincularlo otra vez escribe: whatsapp vincular');
    } else if (reason === 440) {
      console.warn('[WhatsApp] Otro programa usa esta misma sesión. Para volver a conectar escribe: whatsapp vincular');
    } else if (reason === 515) {
      this.reconnect(0); // paso normal justo después de escanear el código
    } else if (wasLinked) {
      this.reconnect(Math.min(MAX_RECONNECT_MS, 2000 * 2 ** this.attempts++));
    } else {
      console.warn('[WhatsApp] El código venció o no se pudo conectar. Para intentar de nuevo escribe: whatsapp vincular');
    }
  }

  private reconnect(delayMs: number): void {
    this.status = 'conectando';
    this.reconnectTimer = setTimeout(() => {
      this.connect().catch((err) => {
        console.warn(`[WhatsApp] Error al reconectar: ${err.message}`);
        this.reconnect(MAX_RECONNECT_MS);
      });
    }, delayMs);
    this.reconnectTimer.unref();
  }

  private closeSocket(): void {
    const socket = this.socket;
    this.socket = null;
    try {
      socket?.end(undefined);
    } catch {}
  }

  private forgetSession(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.closeSocket();
    this.status = 'sin vincular';
    fs.rmSync(this.sessionDir, { recursive: true, force: true });
  }
}
