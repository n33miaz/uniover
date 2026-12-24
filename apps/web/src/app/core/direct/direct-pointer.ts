import { DirectNotSent } from './direct-failure';
import type { Link } from './direct-link';
import { MAX_ABS_SEQ, type DirectAbsoluteTarget } from './direct-messages';
import type { DirectUsage } from './direct-usage';

/**
 * Intervalo mínimo entre duas mensagens de movimento no canal direto (a nuvem usa 32 ms): ele não cobra por pedido e o dedo
 * gera 60 a 120 eventos por segundo. O agente aceita 240 por segundo.
 */
export const DIRECT_POINTER_INTERVAL_MS = 10;
/** Reenvio do último total do ponteiro depois de uma pausa: cobre a mensagem perdida sem retransmissão. */
export const POINTER_TAIL_MS = 60;
/** Acima disto no buffer do canal do ponteiro, a mensagem é pulada (a próxima traz a soma). */
const MAX_BUFFERED_BYTES = 16_384;

/**
 * What goes over the unordered pointer channel: the running totals of the movement and the absolute positions. The
 * caller decides whether the channel may be used; this only numbers, adds up and sends.
 */
export class DirectPointerStream {
  // Os totais do ponteiro desde que o canal abriu, e o número da última mensagem.
  private seq = 0;
  /** A última posição absoluta (toque na imagem da tela do PC) enviada: cresce a cada posição e o toque leva o maior. */
  private absSeq = 0;
  private totals = { x: 0, y: 0, w: 0, h: 0 };
  private tailTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly usage: DirectUsage) {}

  /** The number of the last absolute position sent. */
  get lastAbsolute(): number {
    return this.absSeq;
  }

  /** The totals as of now, in the shape a command carries them. */
  snapshot(): { s: number; x: number; y: number; w: number; h: number } {
    const { x, y, w, h } = this.totals;
    return { s: this.seq, x, y, w, h };
  }

  /** A new channel counts from zero; absolute positions keep growing. */
  reset(): void {
    this.seq = 0;
    this.totals = { x: 0, y: 0, w: 0, h: 0 };
  }

  /** Drops the pending resend of the last total. */
  stop(): void {
    if (this.tailTimer !== null) clearTimeout(this.tailTimer);
    this.tailTimer = null;
  }

  /** `serving` says, at the time of the resend, whether `link` is still the channel in use. */
  move(
    link: Link,
    dx: number,
    dy: number,
    scrollX: number,
    scrollY: number,
    serving: () => boolean,
  ): void {
    this.totals.x += dx;
    this.totals.y += dy;
    this.totals.w += scrollX;
    this.totals.h += scrollY;
    const heartbeat = dx === 0 && dy === 0 && scrollX === 0 && scrollY === 0;
    this.seq++;
    this.emit(link, heartbeat);
    this.usage.note(link.sessionId);
    // Uma pausa depois do último movimento: o mesmo total outra vez (o agente ignora se a primeira chegou).
    if (this.tailTimer !== null) clearTimeout(this.tailTimer);
    this.tailTimer = setTimeout(() => {
      this.tailTimer = null;
      if (serving()) this.emit(link, false);
    }, POINTER_TAIL_MS);
  }

  /** Sends an absolute position, or skips it while the channel cannot take it: the next one corrects it. */
  absolute(link: Link, target: DirectAbsoluteTarget): void {
    if (link.pointer.readyState !== 'open' || link.pointer.bufferedAmount > MAX_BUFFERED_BYTES) {
      return;
    }
    const next = this.absSeq + 1;
    if (next > MAX_ABS_SEQ) throw new DirectNotSent();
    try {
      link.pointer.send(JSON.stringify({ k: 'abs', s: next, ...target }));
      this.absSeq = next;
      this.usage.note(link.sessionId);
    } catch {
      // o canal fechou agora: o `close` já derruba o estado
    }
  }

  private emit(link: Link, heartbeat: boolean): void {
    if (link.pointer.readyState !== 'open' || link.pointer.bufferedAmount > MAX_BUFFERED_BYTES)
      return;
    const message: Record<string, unknown> = { k: 'ptr', ...this.snapshot() };
    if (heartbeat) message['hb'] = 1;
    try {
      link.pointer.send(JSON.stringify(message));
    } catch {
      // o canal fechou agora: o `close` já derruba o estado
    }
  }
}
