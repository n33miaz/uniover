import { TimeoutError } from 'rxjs';
import type { AddSelectStatus, TvAddApi } from './tv-add-api';

/** The request went past its limit without an answer. */
export class StepTimeout extends Error {}

/**
 * The request, but with a limit: without an answer in `ms` it fails with `StepTimeout` and the step shows what to do. An
 * answer that comes later is ignored (whoever waited has already moved on).
 */
export function withDeadline<T>(request: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new StepTimeout()), ms);
  });
  return Promise.race([request, limit]).finally(() => clearTimeout(timer));
}

/** The limits of the switch. They are read when each one is needed, so the flow may pass itself. */
export interface SwitchLimits {
  /** How long the PC may take to answer the switch request. */
  readonly waitMs: number;
  /** How long to wait for the PC to confirm the switch, and the interval between the searches that check it. */
  readonly switchMs: number;
  readonly switchPollMs: number;
  /** The limit of the first search that checks the switch, and the longest one of the next. */
  readonly switchScanMs: number;
  readonly switchScanMaxMs: number;
}

/**
 * How the switch ended: `done` (a search showed the TV as the one of the PC), `switch` (the PC did not confirm in time),
 * or why the PC refused it. `failed` is also the answer of a step that was left, which nobody reads.
 */
export type SwitchOutcome = Exclude<AddSelectStatus, 'ok'> | 'switch' | 'done';

/**
 * Asks the PC to control the chosen TV (`tv.select.v1`) and waits for a search to show it as its own: the connector
 * restarts in between, so a search that fails is only repeated. `current` tells whether the step still waits for this.
 * It fails with `StepTimeout` when the PC does not answer the request itself.
 */
export async function switchPcTv(
  api: Pick<TvAddApi, 'select' | 'scan'>,
  slug: string,
  tvId: string,
  limits: SwitchLimits,
  current: () => boolean,
): Promise<SwitchOutcome> {
  const status = await withDeadline(api.select(slug, tvId), limits.waitMs);
  if (status !== 'ok') return status;
  const until = Date.now() + limits.switchMs;
  let limit = limits.switchScanMs;
  for (;;) {
    if (!current()) return 'failed';
    const left = until - Date.now();
    if (left <= 0) return 'switch';
    const ms = Math.min(limit, left);
    const seen = await withDeadline(api.scan(slug, ms), ms).catch((error: unknown) => {
      // Only a search that went past its limit asks for more time; one refused at once is repeated with the same.
      if (error instanceof StepTimeout || error instanceof TimeoutError) {
        limit = Math.min(limit * 2, limits.switchScanMaxMs);
      }
      return null;
    });
    if (seen?.status === 'ok' && seen.items.some((item) => item.id === tvId && item.controlled)) {
      return 'done';
    }
    const rest = until - Date.now();
    if (rest <= 0) return 'switch';
    await new Promise((done) => setTimeout(done, Math.min(limits.switchPollMs, rest)));
  }
}
