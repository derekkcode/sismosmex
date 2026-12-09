/**
 * CONEXIÓN CON WHATSAPP COMO DISPOSITIVO VINCULADO (EL MISMO MECANISMO DE WHATSAPP WEB)
 *
 * La sesión vinculada equivale a una contraseña: se guarda fuera del proyecto, y el código QR o de vinculación solo se
 * muestra en la consola del servidor, nunca por la red. De los mensajes del número solo se leen los comandos (del chat
 * consigo mismo y de los chats directos, que solo se atienden si los envía un administrador) y los que el mismo número
 * envía a los grupos de reportes; ninguno se guarda.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { proto, WAMessage, WASocket } from 'baileys';
// @ts-expect-error no incluye tipos
import qrcode from 'qrcode-terminal';
import type { OutgoingMessage } from './quake-reporter';

const MAX_RECONNECT_MS = 60_000;
const MAX_RESENDABLE = 50;
const MAX_KNOWN_IDS = 300;
// Un comando escrito mientras el servidor estaba apagado ya no vale
const MAX_COMMAND_AGE_MS = 10 * 60_000;
// Cada código de vinculación llega como aviso al teléfono: no se piden sin fin
const MAX_PAIRING_CODES = 3;
// Para subir una imagen a un canal y para que WhatsApp confirme la publicación
const CHANNEL_TIMEOUT_MS = 30_000;

const silentLogger: any = { level: 'silent', child: () => silentLogger };
for (const level of ['trace', 'debug', 'info', 'warn', 'error']) silentLogger[level] = () => {};

export type WhatsAppStatus = 'sin vincular' | 'conectando' | 'esperando la vinculación' | 'conectado' | 'desconectado';

export interface WhatsAppGroup {
  id: string;
  name: string;
  members: number;
}

export interface WhatsAppChannel {
  id: string;
  name: string;
  link: string;
  // null si WhatsApp no dice qué papel tiene el número en el canal
  isAdmin: boolean | null;
}

/** WhatsApp a veces da los datos del canal anidados en thread_metadata */
export function channelInfo(meta: any): WhatsAppChannel {
  const thread = meta.thread_metadata ?? {};
  const name = meta.name ?? thread.name?.text ?? thread.name;
  const invite = meta.invite ?? thread.invite;
  const role = meta.viewer_metadata?.role;
  return {
    id: meta.id,
    name: typeof name === 'string' && name ? name : 'Canal',
    link: invite ? `https://whatsapp.com/channel/${invite}` : '',
    isAdmin: role ? ['OWNER', 'ADMIN'].includes(String(role).toUpperCase()) : null,
  };
}

export interface WhatsAppEvents {
  onOpen: () => void;
  /** Mensaje escrito en el chat del número consigo mismo */
  onOwnChatMessage: (text: string, chat: string) => void;
  /** Mensaje que este mismo número envió a un grupo de reportes desde otro dispositivo o servidor */
  onOwnGroupMessage: (text: string, group: string) => void;
  /** Mensaje de otra persona en un chat directo, con el número que lo envía */
  onDirectMessage: (text: string, chat: string, sender: string) => void;
}

export class WhatsAppClient {
  status: WhatsAppStatus;
  private socket: WASocket | null = null;
  private lib: typeof import('baileys') | null = null;
  private attempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  // Vinculación con código en vez de QR: el número y cuántos códigos se han pedido
  private pairing: { phone: string; codes: number } | null = null;
  private pairingSocket: WASocket | null = null;
  // Mensajes enviados que algún teléfono del grupo puede volver a pedir si no logró descifrarlos
  private readonly resendable = new Map<string, proto.IMessage>();
  // Los mensajes que envía este servidor y los ya atendidos no se vuelven a procesar
  private readonly knownIds = new Set<string>();

  constructor(private readonly sessionDir: string, private readonly isReportGroup: (jid: string) => boolean, private readonly events: WhatsAppEvents) {
    this.status = this.isLinked ? 'desconectado' : 'sin vincular';
  }

  /** Al pedir un código de vinculación ya se guarda el número, pero no queda vinculado hasta escribirlo en el teléfono */
  get isLinked(): boolean {
    const me = this.readCreds()?.me;
    return Boolean(me?.id && (me.lid || this.readCreds()?.registered));
  }

  /** El número vinculado, como lo usa WhatsApp */
  get linkedNumber(): string {
    return this.isLinked ? String(this.readCreds().me.id).split(/[:@]/)[0] : '';
  }

  /** Empieza a vincular un número: con código QR o, si se da el número, con un código de 8 letras */
  async link(phone = ''): Promise<void> {
    // Lo que haya quedado de un intento anterior no sirve
    if (!this.isLinked) fs.rmSync(this.sessionDir, { recursive: true, force: true });
    this.pairing = phone ? { phone, codes: 0 } : null;
    await this.connect();
  }

  async connect(): Promise<void> {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.closeSocket();
    this.status = 'conectando';

    const lib = await import('baileys');
    this.lib = lib;
    const { Browsers, default: makeWASocket, makeCacheableSignalKeyStore, useMultiFileAuthState } = lib;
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
      if (qr) this.showLinking(socket, qr);
      if (connection === 'open') {
        this.attempts = 0;
        this.pairing = null;
        this.status = 'conectado';
        console.log('[WhatsApp] Conectado.');
        this.events.onOpen();
      }
      if (connection === 'close') this.handleClose((lastDisconnect?.error as any)?.output?.statusCode);
    });
    socket.ev.on('messages.upsert', ({ messages }) => {
      if (this.socket !== socket) return;
      for (const message of messages) {
        this.handleMessage(socket, message).catch((err) => console.warn(`[WhatsApp] No se pudo leer un mensaje: ${err.message}`));
      }
    });
  }

  /** Cierra la sesión en WhatsApp y la borra de esta computadora */
  async unlink(): Promise<void> {
    if (this.status === 'conectado') await this.socket?.logout().catch(() => {});
    this.pairing = null;
    this.forgetSession();
  }

  async groups(): Promise<WhatsAppGroup[]> {
    const groups = Object.values(await this.connectedSocket().groupFetchAllParticipating());
    return groups
      .map(({ id, subject, size, participants }) => ({ id, name: subject, members: size ?? participants.length }))
      .sort((a, b) => a.name.localeCompare(b.name, 'es'));
  }

  /** El canal de un enlace de invitación (https://whatsapp.com/channel/...); null si no existe */
  async channel(inviteCode: string): Promise<WhatsAppChannel | null> {
    const meta = await this.connectedSocket().newsletterMetadata('invite', inviteCode);
    return meta?.id ? channelInfo(meta) : null;
  }

  async send(jid: string, message: OutgoingMessage): Promise<void> {
    if (jid.endsWith('@newsletter')) {
      await this.publish(jid, message);
      return;
    }
    const { text, picture } = message;
    const socket = this.connectedSocket();
    // El id se conoce antes de enviar para reconocer el mensaje cuando WhatsApp lo devuelve
    const messageId = this.lib!.generateMessageIDV2(socket.user?.id);
    this.remember(messageId);
    const sent = await socket.sendMessage(jid, picture
      ? { image: picture.image, caption: text, mimetype: 'image/jpeg', jpegThumbnail: picture.thumbnail.toString('base64'), width: picture.size, height: picture.size }
      : { text }, { messageId });
    if (!sent?.key.id || !sent.message) return;
    this.resendable.set(sent.key.id, sent.message);
    if (this.resendable.size > MAX_RESENDABLE) this.resendable.delete(this.resendable.keys().next().value!);
  }

  /**
   * Publica en un canal y espera a que WhatsApp lo confirme. La librería sube las imágenes de los canales como las de un
   * chat y WhatsApp no las publica: van al servidor de canales y se envían con el identificador que devuelve. Si WhatsApp
   * rechaza la imagen se publica solo el texto.
   * @returns si la publicación lleva su imagen
   */
  async publish(jid: string, { text, picture }: OutgoingMessage): Promise<boolean> {
    const socket = this.connectedSocket();
    if (picture) {
      try {
        const upload = await this.uploadChannelImage(socket, picture.image);
        await this.relayToChannel(socket, jid, {
          imageMessage: {
            url: upload.url,
            directPath: upload.directPath,
            mimetype: 'image/jpeg',
            fileSha256: upload.sha256,
            fileLength: picture.image.length,
            width: picture.size,
            height: picture.size,
            caption: text,
          },
        }, upload.handle);
        return true;
      } catch (err) {
        console.warn(`[WhatsApp] El canal no aceptó la imagen; se publica solo el texto: ${(err as Error).message}`);
      }
    }
    await this.relayToChannel(socket, jid, { extendedTextMessage: { text } });
    return !picture;
  }

  private async uploadChannelImage(socket: WASocket, image: Buffer): Promise<{ url: string; directPath: string; handle: string; sha256: Buffer }> {
    const sha256 = crypto.createHash('sha256').update(image).digest();
    const token = sha256.toString('base64url');
    const { auth, hosts } = await socket.refreshMediaConn(false);
    let failure = new Error('WhatsApp no dio un servidor para subir la imagen');
    for (const { hostname } of hosts) {
      try {
        const response = await fetch(`https://${hostname}/newsletter/newsletter-image/${token}?auth=${encodeURIComponent(auth)}&token=${token}`, {
          method: 'POST',
          body: new Uint8Array(image),
          headers: { 'Content-Type': 'application/octet-stream', Origin: 'https://web.whatsapp.com' },
          signal: AbortSignal.timeout(CHANNEL_TIMEOUT_MS),
        });
        const result = await response.json().catch(() => ({}));
        if (response.ok && result.direct_path && result.handle) return { url: result.url, directPath: result.direct_path, handle: result.handle, sha256 };
        failure = new Error(`la subida de la imagen respondió ${response.status} ${JSON.stringify(result).slice(0, 200)}`);
      } catch (err) {
        failure = err as Error;
      }
    }
    throw failure;
  }

  private async relayToChannel(socket: WASocket, jid: string, content: proto.IMessage, mediaId?: string): Promise<void> {
    const { encodeNewsletterMessage, generateMessageIDV2, proto: messages } = this.lib!;
    const id = generateMessageIDV2(socket.user?.id);
    this.remember(id);
    const ack = await socket.query({
      tag: 'message',
      attrs: { to: jid, id, type: mediaId ? 'media' : 'text', ...(mediaId ? { media_id: mediaId } : {}) },
      content: [{ tag: 'plaintext', attrs: mediaId ? { mediatype: 'image' } : {}, content: encodeNewsletterMessage(messages.Message.fromObject(content)) }],
    }, CHANNEL_TIMEOUT_MS);
    if (ack?.attrs?.error) throw new Error(`WhatsApp rechazó la publicación en el canal (código ${ack.attrs.error})`);
  }

  /** El chat del número vinculado consigo mismo, para las pruebas y las respuestas a los comandos */
  async ownChat(): Promise<string> {
    const { jidNormalizedUser } = await import('baileys');
    return jidNormalizedUser(this.connectedSocket().user!.id);
  }

  private connectedSocket(): WASocket {
    if (!this.socket || this.status !== 'conectado') throw new Error('WhatsApp no está conectado.');
    return this.socket;
  }

  private readCreds(): any {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.sessionDir, 'creds.json'), 'utf8'));
    } catch {
      return null;
    }
  }

  private showLinking(socket: WASocket, qr: string): void {
    this.status = 'esperando la vinculación';
    if (!this.pairing) {
      qrcode.generate(qr, { small: true }, (code: string) => {
        console.log(`\n${code}\n[WhatsApp] En el teléfono: WhatsApp > Dispositivos vinculados > Vincular un dispositivo, y escanea este código.`);
      });
      return;
    }
    // Un solo código por conexión: el mismo sirve hasta que vence
    if (this.pairingSocket === socket) return;
    this.pairingSocket = socket;
    this.pairing.codes++;
    socket.requestPairingCode(this.pairing.phone).then((code) => {
      console.log(`[WhatsApp] Código para vincular el número: ${code.slice(0, 4)}-${code.slice(4)}`);
      console.log('[WhatsApp] En el teléfono del chip: WhatsApp > Dispositivos vinculados > Vincular un dispositivo > Vincular con el número de teléfono, y escribe el código.');
    }).catch((err) => console.warn(`[WhatsApp] No se pudo pedir el código de vinculación: ${err.message}`));
  }

  private async handleMessage(socket: WASocket, message: WAMessage): Promise<void> {
    const { key } = message;
    if (!key.id || !key.remoteJid || this.knownIds.has(key.id)) return;
    this.remember(key.id);
    const { isLidUser, isPnUser, normalizeMessageContent, toNumber } = this.lib!;
    if (Date.now() - toNumber(message.messageTimestamp as number) * 1000 > MAX_COMMAND_AGE_MS) return;
    const content = normalizeMessageContent(message.message);
    const text = (content?.conversation || content?.extendedTextMessage?.text || content?.imageMessage?.caption || '').trim();
    if (!text) return;
    if (key.fromMe) {
      if (this.isReportGroup(key.remoteJid)) this.events.onOwnGroupMessage(text, key.remoteJid);
      else if (this.isOwnChat(socket, key)) this.events.onOwnChatMessage(text, key.remoteJid);
      return;
    }
    // De otras personas solo cuentan los chats directos, y quién escribe
    if (!isPnUser(key.remoteJid) && !isLidUser(key.remoteJid)) return;
    const sender = await this.phoneOf(socket, key);
    if (sender) this.events.onDirectMessage(text, key.remoteJid, sender);
  }

  /** El número de quien escribe; WhatsApp a veces solo da su identificador interno (LID) */
  private async phoneOf(socket: WASocket, key: WAMessage['key']): Promise<string> {
    const { isLidUser, isPnUser, jidDecode } = this.lib!;
    const phoneJid = [key.remoteJid, key.remoteJidAlt].find((jid) => isPnUser(jid ?? undefined)) ??
      (isLidUser(key.remoteJid!) ? await socket.signalRepository.lidMapping.getPNForLID(key.remoteJid!) : null);
    return phoneJid ? jidDecode(phoneJid)?.user ?? '' : '';
  }

  /** El chat consigo mismo puede llegar con el número o con el identificador interno (LID) */
  private isOwnChat(socket: WASocket, key: WAMessage['key']): boolean {
    const { jidNormalizedUser } = this.lib!;
    const own = [socket.user?.id, socket.user?.lid].filter((jid): jid is string => Boolean(jid)).map(jidNormalizedUser);
    return [key.remoteJid, key.remoteJidAlt].some((jid) => jid && own.includes(jidNormalizedUser(jid)));
  }

  private remember(id: string): void {
    this.knownIds.add(id);
    if (this.knownIds.size > MAX_KNOWN_IDS) this.knownIds.delete(this.knownIds.values().next().value!);
  }

  private handleClose(reason: number | undefined): void {
    const wasLinked = this.isLinked;
    this.closeSocket();
    this.status = wasLinked ? 'desconectado' : 'sin vincular';
    // Códigos de DisconnectReason de Baileys
    if (reason === 401 || reason === 403) {
      this.forgetSession();
      console.warn('[WhatsApp] WhatsApp cerró la sesión de este número. Para vincularlo otra vez escribe "whatsapp vincular" o reinicia el servidor.');
    } else if (reason === 440) {
      console.warn('[WhatsApp] Otro programa usa esta misma sesión. Para volver a conectar escribe "whatsapp vincular" o reinicia el servidor.');
    } else if (reason === 515) {
      this.reconnect(0); // paso normal justo después de vincular
    } else if (wasLinked) {
      this.reconnect(Math.min(MAX_RECONNECT_MS, 2000 * 2 ** this.attempts++));
    } else if (this.pairing && this.pairing.codes < MAX_PAIRING_CODES) {
      // El código venció sin usarse: se pide otro, desde cero
      fs.rmSync(this.sessionDir, { recursive: true, force: true });
      this.reconnect(2000);
    } else {
      this.pairing = null;
      console.warn('[WhatsApp] El código venció o no se pudo conectar. Para intentar de nuevo escribe "whatsapp vincular" o reinicia el servidor.');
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
