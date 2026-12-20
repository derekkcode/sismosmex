/**
 * MENSAJES INFORMATIVOS EN LOS MONITORES
 *
 * Un aviso de color bajo el reloj de todos los monitores conectados, durante un tiempo. Se pone desde la consola o por
 * WhatsApp: info <mensaje> [duración] [color]. Solo llega a los monitores, nunca a los grupos ni al canal. Hay uno a la
 * vez: uno nuevo reemplaza al anterior, y "info stop" lo quita. Los monitores que se abren mientras dura también lo ven
 */

export const INFO_SECONDS = { default: 30, min: 3, max: 24 * 3600 };
export const INFO_MAX_LENGTH = 200;

export interface InfoColor {
  name: string;
  background: string;
  foreground: string;
}

export interface InfoMessage {
  id: string;
  text: string;
  color: string;
  background: string;
  foreground: string;
  startedAt: number;
  expiresAt: number;
}

export interface InfoRequest {
  text: string;
  seconds: number;
  color: InfoColor;
}

const DARK_TEXT = '#111111';
const LIGHT_TEXT = '#ffffff';

const PALETTE: InfoColor[] = [
  { name: 'amarillo', background: '#facc15', foreground: DARK_TEXT },
  { name: 'naranja', background: '#fb923c', foreground: DARK_TEXT },
  { name: 'rojo', background: '#dc2626', foreground: LIGHT_TEXT },
  { name: 'verde', background: '#16a34a', foreground: LIGHT_TEXT },
  { name: 'azul', background: '#2563eb', foreground: LIGHT_TEXT },
  { name: 'celeste', background: '#38bdf8', foreground: DARK_TEXT },
  { name: 'morado', background: '#9333ea', foreground: LIGHT_TEXT },
  { name: 'rosa', background: '#ec4899', foreground: LIGHT_TEXT },
  { name: 'blanco', background: '#f8fafc', foreground: DARK_TEXT },
  { name: 'gris', background: '#475569', foreground: LIGHT_TEXT },
  { name: 'negro', background: '#0b1220', foreground: LIGHT_TEXT },
];
const DEFAULT_COLOR = PALETTE[0];

// También en inglés y con otras formas de escribirlos
const ALIASES: Record<string, string> = {
  yellow: 'amarillo', orange: 'naranja', anaranjado: 'naranja', red: 'rojo', green: 'verde', blue: 'azul',
  cyan: 'celeste', cian: 'celeste', turquesa: 'celeste', purple: 'morado', violeta: 'morado', lila: 'morado',
  pink: 'rosa', rosado: 'rosa', white: 'blanco', gray: 'gris', grey: 'gris', black: 'negro',
};

const COLOR_NAMES = PALETTE.map(({ name }) => name).join(', ');
export const INFO_USAGE = 'Uso: info <mensaje> [duración] [color]. Ej.: info Mantenimiento a las 10 pm 5m azul\n' +
  `Duración en segundos (30), minutos (5m) u horas (2h), de ${INFO_SECONDS.min} s a 24 h; ${INFO_SECONDS.default} s si no la pones.\n` +
  `Colores: ${COLOR_NAMES} o uno como #ff8800; amarillo si no lo pones. "info stop" lo quita.`;

const STOP_WORDS = /^(stop|quitar|borrar|detener|fin|terminar|parar)$/i;
const DURATION = /^(\d+(?:[.,]\d+)?)(s|seg|segs|segundos?|m|min|mins|minutos?|h|hr|hrs|horas?)?$/i;
const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const QUOTES = /^["'“”«‘’]+|["'“”»‘’]+$/g;

/** Un color por su nombre (en español o en inglés) o en hexadecimal (#f80 o #ff8800); null si no lo es */
export function parseInfoColor(word: string): InfoColor | null {
  const key = word.toLowerCase();
  const named = PALETTE.find(({ name }) => name === (ALIASES[key] ?? key));
  if (named) return named;
  const hex = word.match(HEX)?.[1];
  if (!hex) return null;
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
  // Letras oscuras sobre los colores claros, blancas sobre los oscuros
  const light = (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.6;
  return { name: `#${full.toLowerCase()}`, background: `#${full.toLowerCase()}`, foreground: light ? DARK_TEXT : LIGHT_TEXT };
}

/** Segundos de una duración como 30, 30s, 5m o 2h; null si no lo es */
export function parseInfoDuration(word: string): number | null {
  const match = word.match(DURATION);
  if (!match) return null;
  const value = Number(match[1].replace(',', '.'));
  const unit = (match[2] ?? 's').toLowerCase();
  return Math.round(value * (unit.startsWith('h') ? 3600 : unit.startsWith('m') ? 60 : 1));
}

/** El mensaje con su duración y su color, que van al final y en cualquier orden */
export function parseInfoArgs(args: string[]): InfoRequest | { error: string } {
  const words = args.filter(Boolean);
  let seconds: number | null = null;
  let color: InfoColor | null = null;
  while (words.length > 1) {
    const last = words[words.length - 1];
    const asColor: InfoColor | null = color ? null : parseInfoColor(last);
    const asSeconds: number | null = asColor || seconds !== null ? null : parseInfoDuration(last);
    if (asColor) color = asColor;
    else if (asSeconds !== null) seconds = asSeconds;
    else break;
    words.pop();
  }
  const text = words.join(' ').replace(QUOTES, '').trim();
  if (!text) return { error: 'Escribe el mensaje.' };
  if (text.length > INFO_MAX_LENGTH) return { error: `El mensaje es muy largo: hasta ${INFO_MAX_LENGTH} letras (tiene ${text.length}).` };
  if (seconds !== null && !(seconds >= INFO_SECONDS.min && seconds <= INFO_SECONDS.max)) {
    return { error: `La duración va de ${INFO_SECONDS.min} s a 24 h.` };
  }
  return { text, seconds: seconds ?? INFO_SECONDS.default, color: color ?? DEFAULT_COLOR };
}

/** 45 s, 5 min, 2 h 30 min */
export function formatInfoDuration(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.round((seconds % 3600) / 60);
  if (hours === 0) return `${minutes} min`;
  return minutes ? `${hours} h ${minutes} min` : `${hours} h`;
}

export class InfoMessages {
  private current: InfoMessage | null = null;
  private count = 0;

  constructor(
    private readonly broadcast: (message: object) => void,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** El que se ve ahora en los monitores; null si no hay o ya terminó */
  snapshot(): InfoMessage | null {
    if (this.current && this.current.expiresAt <= this.now()) this.current = null;
    return this.current;
  }

  show({ text, seconds, color }: InfoRequest): InfoMessage {
    const startedAt = this.now();
    this.current = {
      id: `info_${startedAt}_${++this.count}`,
      text,
      color: color.name,
      background: color.background,
      foreground: color.foreground,
      startedAt,
      expiresAt: startedAt + seconds * 1000,
    };
    this.broadcast({ type: 'info_message', message: this.current, serverTime: startedAt });
    return this.current;
  }

  /** Quita el mensaje de los monitores; false si no había ninguno */
  clear(): boolean {
    const had = Boolean(this.snapshot());
    this.current = null;
    this.broadcast({ type: 'info_message', message: null, serverTime: this.now() });
    return had;
  }
}

/** El comando info de la consola y de WhatsApp; devuelve la respuesta */
export function infoCommand(args: string[], board: InfoMessages): string {
  if (args.length === 0) {
    const current = board.snapshot();
    if (!current) return `No hay ningún mensaje informativo en los monitores.\n${INFO_USAGE}`;
    const left = Math.max(1, Math.round((current.expiresAt - Date.now()) / 1000));
    return `En los monitores (${current.color}, queda${left === 1 ? '' : 'n'} ${formatInfoDuration(left)}): "${current.text}". Para quitarlo: info stop`;
  }
  if (args.length === 1 && STOP_WORDS.test(args[0])) {
    return board.clear() ? 'Mensaje informativo quitado de los monitores.' : 'No había ningún mensaje informativo en los monitores.';
  }
  const request = parseInfoArgs(args);
  if ('error' in request) return `${request.error}\n${INFO_USAGE}`;
  const message = board.show(request);
  return `Mensaje informativo en los monitores durante ${formatInfoDuration(request.seconds)}, en ${message.color}: "${message.text}". ` +
    'No se envía a los grupos ni al canal. Para quitarlo: info stop';
}
