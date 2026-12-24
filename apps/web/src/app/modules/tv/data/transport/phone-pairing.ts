import { Injectable, inject } from '@angular/core';
import type { UniOverTvPairing, UniOverTvRef } from '../../../../core/native/native-plugins';
import { phoneErrorCode, phonePairFailure } from './phone-errors';
import { PhoneTvs } from './phone-tvs';

/** The app leaves some seconds between two searches: how long a new one waits for its turn, and how often it asks. */
export const SEARCH_TURN_MS = 12_000;
export const SEARCH_RETRY_MS = 2_000;

export type PhonePairMethod = 'code' | 'allow' | 'none';

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** Finds TVs with the phone and pairs the phone with one of them. Fails with the errors the pairing screens explain. */
@Injectable({ providedIn: 'root' })
export class PhonePairing {
  private readonly phones = inject(PhoneTvs);
  private readonly ended = new Map<string, UniOverTvPairing>();
  private waiting: { id: string; done: (event: UniOverTvPairing) => void } | null = null;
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

  /** The TV shows its code or its question. `foundId` is the one of the search. */
  async start(foundId: string): Promise<PhonePairMethod> {
    this.listen();
    this.ended.delete(foundId);
    return (await this.asked(this.plugin().pairStart({ id: foundId }))).method;
  }

  async finish(foundId: string, code: string): Promise<UniOverTvRef> {
    return (await this.asked(this.plugin().pairFinish({ id: foundId, code }))).tv;
  }

  /** Waits for the TV to accept without a code; `null` when nobody accepted in `ms`. */
  async accepted(foundId: string, ms: number): Promise<UniOverTvRef | null> {
    const event = this.ended.get(foundId) ?? (await this.nextEnd(foundId, ms));
    return event?.phase === 'done' ? (event.tv ?? null) : null;
  }

  /** The person left: the TV may take the code or the question away. */
  cancel(foundId: string): void {
    this.waiting = null;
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
    this.plugin().addListener('tvPairing', (event) => {
      this.ended.set(event.id, event);
      if (this.waiting?.id !== event.id) return;
      this.waiting.done(event);
      this.waiting = null;
    });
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
