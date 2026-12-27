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
/**
 * The longest the channel itself may stay silent while the image under it still arrives: a full image link delays the answers
 * of a channel that is alive, but a dead one must still be noticed.
 */
export const STALL_LIMIT_MS = 15_000;
/** Prazo para o agente firmar a escala de relógio (dois sinais de vida): sem ela, nenhum comando é aceito. */
export const CLOCK_TIMEOUT_MS = 4_000;
/** After the phone changes network, how long the channel may bring nothing before it counts as stalled. */
export const CHECK_MS = 1_500;
/** Between two pings of the opening when the agent answers nothing (each may be lost: the channel does not send again). */
export const CLOCK_RETRY_MS = 120;

export const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface Opening {
  readonly synced: Promise<void>;
  readonly resolve: () => void;
  done: boolean;
  /** {@link DirectClock.sync} is waiting: the second ping has left. */
  waiting: boolean;
  /** The number of its last ping: an answer to an older one has the next ping already on its way. */
  last: number;
  repeated: boolean;
}

/** O sinal de vida do canal direto: a escala de relógio, o RTT e a contagem de canal parado. */
export class DirectClock {
  /** The scale being agreed on by the channel that opens. */
  private opening: Opening | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastPong = 0;
  /** Verificações seguidas do sinal de vida acima de `STALL_MS` (o canal só cai na segunda). */
  private stallStrikes = 0;
  /** The deadline of {@link check}, while it waits. */
  private checkTimer: ReturnType<typeof setTimeout> | null = null;
  private pingCount = 0;
  private readonly sentAt = new Map<number, number>();
  private lastRtt: number | null = null;

  /**
   * The first of the two pings that agree on the clock scale, right behind the token: its answer comes with the `ready`. The
   * agent ignores it if it arrives before the token; {@link sync} covers that.
   */
  begin(link: Link): void {
    let resolve: () => void = () => undefined;
    const synced = new Promise<void>((done) => (resolve = done));
    this.opening = { synced, resolve, done: false, waiting: false, last: 0, repeated: false };
    this.pingOpening(link, this.opening);
  }

  /**
   * Manda o segundo sinal de vida e espera o agente dizer que tem a escala de relógio (`c` no `pong`). O segundo só sai com o
   * agente já tendo respondido ao primeiro envio (o `ready`): as duas amostras são de idas diferentes.
   */
  async sync(link: Link): Promise<void> {
    const opening = this.opening;
    if (opening === null || opening.done) return;
    opening.waiting = true;
    this.pingOpening(link, opening);
    const timer = setInterval(() => this.pingOpening(link, opening), CLOCK_RETRY_MS);
    try {
      await Promise.race([
        opening.synced,
        link.dropped,
        pause(CLOCK_TIMEOUT_MS).then(() => Promise.reject(new Error('sem relógio'))),
      ]);
    } finally {
      clearInterval(timer);
      this.opening = null;
    }
  }

  /** O agente disse que tem a escala: solta quem espera em {@link sync}. */
  synced(): void {
    if (this.opening === null) return;
    this.opening.done = true;
    this.opening.resolve();
  }

  /** The agent answered ping `n` and still needs another one: it goes now, once; after that only {@link CLOCK_RETRY_MS} repeats. */
  unsynced(link: Link, n: number): void {
    const opening = this.opening;
    if (!opening?.waiting || opening.repeated || n !== opening.last) return;
    opening.repeated = true;
    this.pingOpening(link, opening);
  }

  private pingOpening(link: Link, opening: Opening): void {
    this.send(link);
    opening.last = this.pingCount;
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
    this.endCheck();
    this.sentAt.clear();
  }

  /** Pings now, and calls `silent` when the channel brings nothing within {@link CHECK_MS}. `false`: one was already waiting. */
  check(link: Link, silent: () => void): boolean {
    if (this.checkTimer !== null) return false;
    this.checkTimer = setTimeout(() => {
      this.checkTimer = null;
      silent();
    }, CHECK_MS);
    this.send(link);
    return true;
  }

  private endCheck(): void {
    if (this.checkTimer !== null) clearTimeout(this.checkTimer);
    this.checkTimer = null;
  }

  /** Something else arrived on the channel in use: it is alive. */
  alive(): void {
    this.lastPong = Date.now();
    this.stallStrikes = 0;
    this.endCheck();
  }

  /** How long ago the channel itself last brought something (ms). */
  silentMs(): number {
    return Date.now() - this.lastPong;
  }

  /** The channel itself has been silent past {@link STALL_MS}. */
  silent(): boolean {
    return this.silentMs() > STALL_MS;
  }

  /** Uma resposta do canal em uso: devolve o RTT (ms), ou `null` se o sinal de vida dela já não é lembrado. */
  answered(n: number): number | null {
    this.alive();
    const sent = this.sentAt.get(n);
    if (sent === undefined) return null;
    this.sentAt.delete(n);
    this.lastRtt = Math.max(0, Math.round(performance.now() - sent));
    return this.lastRtt;
  }

  /** Confere o silêncio uma vez por sinal de vida: `true` quando o canal deve ser dado por parado. */
  stalled(imageAt = 0): boolean {
    const now = Date.now();
    // The image still arriving excuses late answers, up to STALL_LIMIT_MS of silence of the channel itself.
    const excused = now - imageAt <= STALL_MS && now - this.lastPong <= STALL_LIMIT_MS;
    if (!this.silent() || excused) {
      this.stallStrikes = 0;
      return false;
    }
    // A primeira amostra só avisa (o sinal de vida seguinte é o teste); a segunda seguida derruba o canal.
    this.stallStrikes++;
    return this.stallStrikes >= STALL_CONFIRMATIONS;
  }
}
