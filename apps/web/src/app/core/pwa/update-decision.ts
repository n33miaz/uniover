import { AUTO_APPLY_IDLE_MS, AUTO_APPLY_RETRY_MS } from './pwa-update-options';

/**
 * What asks for the newer version: `worker` (a new worker waits), `takeover` (the worker in control, activated by another
 * window or late, is of another version than this page), `entry` (on opening or return, the server delivers a newer page),
 * `missing` (a code file is gone after a deploy) or `blank` (the page an update brought showed nothing in time).
 */
export type UpdateCause = 'worker' | 'takeover' | 'entry' | 'missing' | 'blank';

export interface UpdateSituation {
  readonly cause: UpdateCause;
  /** There is something newer than this page to go to (not on the first install, nor when it is already that version). */
  readonly newer: boolean;
  /** The notice was asked for on this device (`SHOW_UPDATE_NOTICE`): a new version enters by the tap. */
  readonly tapOnly: boolean;
  /** The page is on its way out. */
  readonly leaving: boolean;
  /** Another swap, check or question of an update is running. */
  readonly stepRunning: boolean;
  /** The page an update brought has not shown its first content. */
  readonly opening: boolean;
  /** What is left of the loop guard of this cause. */
  readonly guardMs: number;
  /** Work a reload would lose or cut (`UnsavedWork`): text, a call, a command, a device under control. */
  readonly working: boolean;
  readonly visible: boolean;
  /** The person has just moved on: a navigation, a return to the app, its start. */
  readonly atPause: boolean;
  /** Since the last touch, key or scroll. */
  readonly sinceUseMs: number;
  /** Another window holds it: one with work or in use or, for the last resort of `blank`, any open one. */
  readonly windowBusy: boolean;
}

type WaitEnd =
  'page-back' | 'step-over' | 'guard-over' | 'work-over' | 'screen-idle' | 'windows-free';

export type UpdateDecision =
  | { readonly act: 'apply'; readonly reason: 'hidden' | 'pause' | 'idle' }
  | {
      readonly act: 'never';
      readonly reason: 'nothing-newer' | 'tap-only' | 'next-entry' | 'already-tried';
    }
  /**
   * `until` is the reason and what ends the wait. `maxMs` is the longest time to the next decision: for a clock (`guard-over`,
   * `screen-idle`) all that is left of it, for the others the longest time the end can go unseen. What a person does has no
   * limit: an update never cuts it.
   */
  | { readonly act: 'wait'; readonly until: WaitEnd; readonly maxMs: number };

/** What is left until a screen counts as idle (0: it is, or nobody sees it). */
export function idleLeftMs({
  visible,
  sinceUseMs,
}: Pick<UpdateSituation, 'visible' | 'sinceUseMs'>): number {
  return visible ? Math.max(0, AUTO_APPLY_IDLE_MS - sinceUseMs) : 0;
}

/**
 * The rule: a newer version enters by itself, with no notice, as soon as nobody would lose anything by it. Until then it waits
 * in silence for what holds it to end, and never enters twice in a row.
 *
 * A change of behaviour starts by a new row in the table of `update-decision.spec.ts`.
 */
export function decideUpdate(now: UpdateSituation): UpdateDecision {
  const { cause } = now;
  const newVersion = cause === 'worker' || cause === 'entry';
  const recovery = cause === 'missing' || cause === 'blank';
  // An entry is a single chance: what holds it leaves the version to the waiting worker or to the next entry.
  const wait = (until: WaitEnd, maxMs = AUTO_APPLY_RETRY_MS): UpdateDecision =>
    cause === 'entry' ? { act: 'never', reason: 'next-entry' } : { act: 'wait', until, maxMs };

  if (!now.newer) return { act: 'never', reason: 'nothing-newer' };
  if (now.tapOnly && newVersion) return { act: 'never', reason: 'tap-only' };
  // A worker can still take over a page on its way out: nobody sees it.
  if (now.leaving && cause !== 'worker') return wait('page-back');
  if (now.stepRunning || (now.opening && !recovery)) return wait('step-over');
  if (now.guardMs > 0)
    return recovery ? { act: 'never', reason: 'already-tried' } : wait('guard-over', now.guardMs);
  if (now.working) return wait('work-over');
  const idleLeft = now.atPause ? 0 : idleLeftMs(now);
  if (idleLeft > 0) return wait('screen-idle', idleLeft);
  if (now.windowBusy) return wait('windows-free');
  return { act: 'apply', reason: !now.visible ? 'hidden' : now.atPause ? 'pause' : 'idle' };
}
