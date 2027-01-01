import {
  AT_ONCE_RETRY_GAP_MS,
  DIRECT_BACKOFF_MS,
  RETURN_RETRY_GAP_MS,
  STABLE_MS,
  STALLED_FIRST_RETRY_MS,
} from './direct-channel-timing';

/** A espera antes de tentar o canal direto outra vez: o recuo e as duas voltas rápidas. Quem decide se deve tentar é o canal. */
export class DirectBackoff {
  private attempts = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** When the scheduled try goes. */
  private dueAt = 0;
  /** Quando foi a última reabertura rápida depois de um canal parado (para não repeti-la em laço). */
  private lastStalledRetryAt = Number.NEGATIVE_INFINITY;
  private lastAtOnceRetryAt = Number.NEGATIVE_INFINITY;
  /** When the last try brought forward by a return of the PC went, or goes. */
  private lastReturnRetryAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly retry: () => void) {}

  /** Há uma nova tentativa marcada. */
  get pending(): boolean {
    return this.timer !== null;
  }

  schedule(reason?: string, imageStays = false): void {
    if (this.timer !== null) return;
    const now = Date.now();
    // O canal que PAROU (não o que falhou ao abrir) volta logo, uma vez por vida estável: não conta no recuo.
    const quick =
      reason === 'stalled' && this.attempts === 0 && now - this.lastStalledRetryAt >= STABLE_MS;
    let wait = STALLED_FIRST_RETRY_MS;
    if (imageStays && now - this.lastAtOnceRetryAt >= AT_ONCE_RETRY_GAP_MS) {
      this.lastAtOnceRetryAt = now;
      wait = 0;
    } else if (quick) {
      this.lastStalledRetryAt = now;
    } else {
      wait = DIRECT_BACKOFF_MS[Math.min(this.attempts, DIRECT_BACKOFF_MS.length - 1)] ?? 60_000;
      this.attempts++;
    }
    this.arm(wait);
  }

  /** The PC is back: the scheduled try goes now, or as soon as {@link RETURN_RETRY_GAP_MS} allows. Never later than it would. */
  hurry(): void {
    if (this.timer === null) return;
    const now = Date.now();
    const at = Math.max(now, this.lastReturnRetryAt + RETURN_RETRY_GAP_MS);
    if (at >= this.dueAt) return;
    this.clear();
    this.lastReturnRetryAt = at;
    this.arm(at - now);
  }

  private arm(wait: number): void {
    this.dueAt = Date.now() + wait;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.retry();
    }, wait);
  }

  /** Cancela a tentativa marcada; o recuo segue de onde estava. */
  clear(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  /** O recuo volta ao início. */
  restart(): void {
    this.attempts = 0;
  }

  /** Esquece tudo o que as falhas anteriores ensinaram. */
  forget(): void {
    this.clear();
    this.restart();
    this.lastStalledRetryAt = Number.NEGATIVE_INFINITY;
    this.lastAtOnceRetryAt = Number.NEGATIVE_INFINITY;
    this.lastReturnRetryAt = Number.NEGATIVE_INFINITY;
  }
}
