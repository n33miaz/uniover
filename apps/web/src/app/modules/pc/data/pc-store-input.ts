import { HttpErrorResponse } from '@angular/common/http';
import { inject } from '@angular/core';
import { PcChoice } from '../../../core/direct/pc-choice';
import { SessionState } from '../../../core/session/session-state';
import { PcApi } from './pc-api';
import { CANCELLED, type PcFailure } from './pc-failure';
import type { PcStoreNotices } from './pc-store-notices';
import { MOVE_SETTLE_MS, type PcStorePointer } from './pc-store-pointer';
import type { PcClickButton, PcClickOptions, PcTextEdit, PcFocusTarget } from './pc-types';

/**
 * How long a text or a key of the input queue waits for the answer. The API gives up at 5 s; past this without an answer the
 * result is uncertain (it may have been typed) and the queue goes on, without what was behind it.
 */
export const INPUT_TIMEOUT_MS = 6_000;

export const ignore = () => undefined;

/**
 * Waits for the request for up to `ms`: returns `true` if the time ran out before the answer (the request itself goes on;
 * only the wait ends), `false` if it ended well, and passes the error on if it failed first.
 */
export function raceTimeout(call: Promise<void>, ms: number): Promise<boolean> {
  return new Promise<boolean>((resolve, reject) => {
    const timer = setTimeout(() => resolve(true), ms);
    call.then(
      () => {
        clearTimeout(timer);
        resolve(false);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** What the input needs from the store that owns it. */
export interface PcStoreInputHost {
  readonly canSend: () => boolean;
  /** The account and PC (`PcChoice.scope`) the state of the store belongs to. */
  readonly account: () => string;
  /** Drops what belonged to the previous account or PC, if it changed. */
  readonly syncAccount: () => void;
  /** The agent knows `pc.click.v2`. */
  readonly supportsClickV2: () => boolean;
  readonly pointer: PcStorePointer;
  readonly notices: PcStoreNotices;
}

/**
 * The texts, keys and clicks of the PC for `PcStore`: the input queue and the clicks that wait for the movement.
 *
 * Created by the store, in its injection context.
 */
export class PcStoreInput {
  private readonly api = inject(PcApi);
  private readonly choice = inject(PcChoice);
  private readonly session = inject(SessionState);

  constructor(private readonly host: PcStoreInputHost) {}

  /**
   * Texts and keys leave through a single queue: the next one only leaves after the previous one ended. They are independent
   * HTTP requests and two in parallel may overtake each other in the API (an Enter would get ahead of the text, a password
   * typed in two pieces would arrive scrambled). The screen does not wait: the field empties right away, and only the start of
   * the next request is delayed (the cost is that keys in a row leave at the pace of one per round trip). A failure cancels
   * what was already waiting behind it: "def" is not typed after "abc" failed.
   */
  private inputTail: Promise<unknown> = Promise.resolve();
  /** Goes up at each failure of the input queue (and each change of account): what was asked before that is cancelled. */
  private inputGeneration = 0;
  /** The clicks asked and still unanswered (the press of the button does not get ahead of them). */
  private readonly clicks = new Set<Promise<unknown>>();

  /** What is in the input queue now; ends when it has all left and been answered. */
  get tail(): Promise<unknown> {
    return this.inputTail;
  }

  /** The account or the PC changed: what was waiting in the queue never leaves. */
  discard(): void {
    this.inputGeneration++;
  }

  /**
   * Puts a text or a key in the input queue (see `inputTail`). Returns the failure of the request itself, or `CANCELLED` if an
   * earlier failure of the queue (or the change of account) cancelled it before leaving: in that case nothing was sent.
   */
  queue(call: () => Promise<void>): Promise<PcFailure | null> {
    if (!this.host.canSend()) return Promise.resolve(this.host.notices.blocked());
    const generation = this.inputGeneration;
    const asked = this.choice.scope();
    const run = this.inputTail.then(async (): Promise<PcFailure | null> => {
      if (generation !== this.inputGeneration || this.choice.scope() !== asked) return CANCELLED;
      // A request that does not answer in time becomes `timeout` (uncertain result) and the queue goes on without what waited.
      const failure = await this.host.notices.run(async () => {
        if (await raceTimeout(call(), INPUT_TIMEOUT_MS))
          throw new HttpErrorResponse({ status: 504 });
      });
      // A late failure of the previous PC cancels nothing of the current one.
      if (failure !== null && this.choice.scope() === asked) this.inputGeneration++;
      return failure;
    });
    this.inputTail = run.then(ignore, ignore);
    return run;
  }

  text(text: string, target?: PcFocusTarget): Promise<PcFailure | null> {
    return this.queue(() =>
      target === undefined ? this.api.text(text) : this.api.text(text, target),
    );
  }

  textEdit(edit: PcTextEdit): Promise<PcFailure | null> {
    return this.queue(() => this.api.edit(edit));
  }

  click(
    button: PcClickButton,
    action?: 'CLICK' | 'DOUBLE' | 'DOWN' | 'UP',
    options?: PcClickOptions,
  ): Promise<PcFailure | null> {
    // The press of the button (drag) waits for the clicks that already left: a tap and, right after, the drag of the double
    // tap are independent requests, and a click that arrived after the `DOWN` would release the button.
    const sending = this.sendClick(button, action, options);
    this.clicks.add(sending);
    // A click that does not answer leaves the list at the deadline (that of the text and key request): a stuck click cannot
    // bar every press of the button forever.
    const forget = () => {
      clearTimeout(expire);
      this.clicks.delete(sending);
    };
    const expire = setTimeout(forget, INPUT_TIMEOUT_MS);
    void sending.then(forget, forget);
    return sending;
  }

  /**
   * Waits for the clicks that exist now to end, for up to `MOVE_SETTLE_MS`. Returns `false` if the time ran out first (a stuck
   * click): the press is given up, as with the movement that does not end, instead of leaving behind it.
   */
  async settleClicks(): Promise<boolean> {
    if (this.clicks.size === 0) return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const giveUp = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), MOVE_SETTLE_MS);
    });
    try {
      return await Promise.race([Promise.allSettled([...this.clicks]).then(() => true), giveUp]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async sendClick(
    button: PcClickButton,
    action?: 'CLICK' | 'DOUBLE' | 'DOWN' | 'UP',
    options?: PcClickOptions,
  ): Promise<PcFailure | null> {
    const { notices, pointer } = this.host;
    this.host.syncAccount();
    if (!this.host.canSend()) return notices.blocked();
    const asked = this.host.account();
    const person = this.session.accountId();
    // Modifier and interval are `pc.click.v2`: an agent that did not declare it does not even receive them (nor through the
    // direct channel, which would refuse the whole message); the tap leaves as usual.
    const extras = this.host.supportsClickV2() ? options : undefined;
    // The movement made after the tap is held until the click leaves: otherwise a newer movement request could overtake it
    // and the click would land on the new target.
    pointer.hold();
    let resumed = false;
    const resume = () => {
      if (resumed) return;
      resumed = true;
      pointer.resume();
    };
    try {
      // Only the movements made BEFORE the click: what the finger moves afterwards does not delay it or change its target.
      if (!(await pointer.settle())) return notices.abandoned();
      // The account or the PC changed while the movement was leaving: the click was not for the PC of now.
      if (this.choice.scope() !== asked) {
        return this.session.accountId() === person ? CANCELLED : notices.blocked();
      }
      // The click request also has a deadline: without an answer it becomes `timeout` (uncertain) and the notice shows.
      const sending = notices.run(async () => {
        const call = extras
          ? this.api.click(button, action, extras)
          : this.api.click(button, action);
        if (await raceTimeout(call, INPUT_TIMEOUT_MS)) {
          throw new HttpErrorResponse({ status: 504 });
        }
      });
      resume(); // the request already left: the held movement comes behind it
      return await sending;
    } finally {
      resume();
    }
  }
}
