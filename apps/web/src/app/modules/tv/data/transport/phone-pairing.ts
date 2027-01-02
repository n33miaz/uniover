import { Injectable, inject } from '@angular/core';
import type { UniOverTvPairing, UniOverTvRef } from '../../../../core/native/native-plugins';
import { phoneErrorCode, phonePairFailure } from './phone-errors';
import { PhoneTvs } from './phone-tvs';

/** The app leaves some seconds between two searches: how long a new one waits for its turn, and how often it asks. */
export const SEARCH_TURN_MS = 12_000;
export const SEARCH_RETRY_MS = 2_000;

export interface PhoneAnswer {
  readonly tv: UniOverTvRef | null;
  readonly error: string | null;
}

export type PhonePairMethod = 'code' | 'allow' | 'none';

declare module '../../../../core/native/native-plugins' {
  interface UniOverTvPlugin {
    /** Each TV of a search still running. An older app never sends it. */
    addListener(eventName: 'tvFound', listener: (tv: UniOverTvRef) => void): unknown;
  }
}

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** Finds TVs with the phone and pairs the phone with one of them. Fails with the errors the pairing screens explain. */
@Injectable({ providedIn: 'root' })
export class PhonePairing {
  private readonly phones = inject(PhoneTvs);
  private readonly ended = new Map<string, UniOverTvPairing>();
  private waiting: { id: string; done: (event: UniOverTvPairing) => void } | null = null;
  private readonly abandoned = new Map<string, (tv: UniOverTvRef) => void>();
  private near: ((tv: UniOverTvRef) => void) | null = null;
  private listening = false;

  async search(): Promise<readonly UniOverTvRef[]> {
    const until = Date.now() + SEARCH_TURN_MS;
    for (;;) {
      try {
        return (await this.plugin().discover({})).tvs;
      } catch (error) {
        const code = phoneErrorCode(error);
        if (code !== 'rate_limited' || Date.now() + SEARCH_RETRY_MS > until) {
          throw phonePairFailure(code);
        }
      }
      await pause(SEARCH_RETRY_MS);
    }
  }

  /**
   * Hands over each TV of the search as soon as the app finds it, and again when its name comes later. Ends with what this
   * returns.
   */
  follow(near: (tv: UniOverTvRef) => void): () => void {
    // Without the app it is the search that fails, and says why.
    if (this.phones.plugin()) this.listen();
    this.near = near;
    return () => {
      if (this.near === near) this.near = null;
    };
  }

  /**
   * The TV shows its code or its question. `foundId` is the one of the search, and `of` the id the app has for the pairing
   * being renewed: another TV is not asked, and the failure is the one of `isAnotherTv`.
   */
  async start(foundId: string, of?: string): Promise<PhonePairMethod> {
    this.listen();
    this.ended.delete(foundId);
    this.abandoned.delete(foundId);
    const options = of === undefined ? { id: foundId } : { id: foundId, of };
    return (await this.asked(this.plugin().pairStart(options))).method;
  }

  async finish(foundId: string, code: string): Promise<UniOverTvRef> {
    return (await this.asked(this.plugin().pairFinish({ id: foundId, code }))).tv;
  }

  /** Waits for the TV to accept without a code; `null` when nobody accepted in `ms`. */
  async accepted(foundId: string, ms: number): Promise<UniOverTvRef | null> {
    return (await this.answer(foundId, ms)).tv;
  }

  /** The same, with the code of the app when the TV did not accept; `null` when nothing was told in `ms`. */
  async answer(foundId: string, ms: number): Promise<PhoneAnswer> {
    const event = this.ended.get(foundId) ?? (await this.nextEnd(foundId, ms));
    return event?.phase === 'done'
      ? { tv: event.tv ?? null, error: null }
      : { tv: null, error: event?.error ?? null };
  }

  /**
   * The person left: the TV may take the code or the question away. `late` gets a TV that accepted anyway, before or after
   * this.
   */
  cancel(foundId: string, late?: (tv: UniOverTvRef) => void): void {
    this.waiting = null;
    if (late) {
      this.abandoned.set(foundId, late);
      this.handLate(foundId);
    }
    this.phones
      .plugin()
      ?.pairCancel({ id: foundId })
      .catch(() => undefined);
  }

  private nextEnd(id: string, ms: number): Promise<UniOverTvPairing | null> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), ms);
      this.waiting = {
        id,
        done: (event) => {
          clearTimeout(timer);
          resolve(event);
        },
      };
    });
  }

  private listen(): void {
    if (this.listening) return;
    this.listening = true;
    const plugin = this.plugin();
    plugin.addListener('tvFound', (tv) => this.near?.(tv));
    plugin.addListener('tvPairing', (event) => {
      this.ended.set(event.id, event);
      this.handLate(event.id);
      if (this.waiting?.id !== event.id) return;
      this.waiting.done(event);
      this.waiting = null;
    });
  }

  private handLate(foundId: string): void {
    const tv = this.ended.get(foundId)?.tv;
    if (tv) this.abandoned.get(foundId)?.(tv);
  }

  private async asked<T>(answer: Promise<T>): Promise<T> {
    try {
      return await answer;
    } catch (error) {
      throw phonePairFailure(phoneErrorCode(error));
    }
  }

  private plugin() {
    const plugin = this.phones.plugin();
    if (!plugin) throw phonePairFailure('unsupported');
    return plugin;
  }
}
