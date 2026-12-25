import type { Link } from './direct-link';

/** De quanto em quanto tempo o sinal de vida vai ao agente (e dá o RTT). */
export const PING_MS = 1_000;
/**
 * Sem resposta do sinal de vida por tanto tempo, o canal é SUSPEITO de parado. Wi-Fi com economia de energia dorme por
 * 2 a 3 s sem perder o canal: só a SEGUNDA amostra seguida acima disto (o próximo sinal de vida) o derruba e a nuvem
 * assume (ver {@link STALL_CONFIRMATIONS}).
 */
export const STALL_MS = 4_500;
/** Quantas verificações seguidas do sinal de vida acima de {@link STALL_MS} dão o canal por parado. */
export const STALL_CONFIRMATIONS = 2;
/** Prazo para o agente firmar a escala de relógio (dois sinais de vida): sem ela, nenhum comando é aceito. */
export const CLOCK_TIMEOUT_MS = 4_000;

export const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** O sinal de vida do canal direto: a escala de relógio, o RTT e a contagem de canal parado. */
export class DirectClock {
  private waiter: (() => void) | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastPong = 0;
  /** Verificações seguidas do sinal de vida acima de `STALL_MS` (o canal só cai na segunda). */
  private stallStrikes = 0;
  private pingCount = 0;
  private readonly sentAt = new Map<number, number>();
  private lastRtt: number | null = null;

  /** Manda o par de sinais de vida que firma a escala de relógio no agente e espera ele dizer que a tem (`c` no `pong`). */
  async sync(link: Link): Promise<void> {
    const synced = new Promise<void>((resolve) => {
      this.waiter = resolve;
    });
    this.send(link);
    const timer = setInterval(() => this.send(link), 120);
    try {
      await Promise.race([
        synced,
        link.dropped,
        pause(CLOCK_TIMEOUT_MS).then(() => Promise.reject(new Error('sem relógio'))),
      ]);
    } finally {
      clearInterval(timer);
      this.waiter = null;
    }
  }

  /** O agente disse que tem a escala: solta quem espera em {@link sync}. */
  synced(): void {
    this.waiter?.();
  }

  send(link: Link): void {
    const n = ++this.pingCount;
    this.sentAt.set(n, performance.now());
    if (this.sentAt.size > 8) this.sentAt.delete(this.sentAt.keys().next().value as number);
    if (link.pointer.readyState !== 'open') return;
    try {
      link.pointer.send(JSON.stringify({ k: 'ping', n, t: Date.now(), r: this.lastRtt }));
    } catch {
      // idem: o `close` derruba
    }
  }

  /** Começa a contar de um canal que acabou de abrir, chamando `beat` a cada {@link PING_MS}. */
  start(beat: () => void): void {
    this.lastPong = Date.now();
    this.stallStrikes = 0;
    this.sentAt.clear();
    this.timer = setInterval(beat, PING_MS);
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.sentAt.clear();
  }

  /** Uma resposta do canal em uso: devolve o RTT (ms), ou `null` se o sinal de vida dela já não é lembrado. */
  answered(n: number): number | null {
    this.lastPong = Date.now();
    this.stallStrikes = 0;
    const sent = this.sentAt.get(n);
    if (sent === undefined) return null;
    this.sentAt.delete(n);
    this.lastRtt = Math.max(0, Math.round(performance.now() - sent));
    return this.lastRtt;
  }

  /** Confere o silêncio uma vez por sinal de vida: `true` quando o canal deve ser dado por parado. */
  stalled(): boolean {
    if (Date.now() - this.lastPong <= STALL_MS) {
      this.stallStrikes = 0;
      return false;
    }
    // A primeira amostra só avisa (o sinal de vida seguinte é o teste); a segunda seguida derruba o canal.
    this.stallStrikes++;
    return this.stallStrikes >= STALL_CONFIRMATIONS;
  }
}
