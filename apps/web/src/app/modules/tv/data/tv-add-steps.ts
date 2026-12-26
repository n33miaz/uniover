import type { AddFoundTv, AddScanStatus, AddTvKind } from './tv-add-api';

/**
 * `scan`: reading who may connect a TV and searching with it, or why that did not work. `swap`: the PC leaves the TV it
 * controls now, asked before anything changes.
 */
export type AddStep = 'scan' | 'found' | 'swap' | 'accept' | 'done';

/** The person sees three screens: search, accept and connected. */
export const ADD_SCREENS = 3;
export const addScreenOf = (step: AddStep): number =>
  step === 'done' ? ADD_SCREENS : step === 'scan' || step === 'found' ? 1 : 2;

/**
 * The accept step: creating the TV, asking, waiting for "Permitir" (Samsung), prompt expired, prompt over without the
 * API being able to tell whether it was accepted (`confirm`: the person says so), code (Android) or failure.
 */
export type AcceptPhase =
  'switching' | 'creating' | 'asking' | 'waiting' | 'expired' | 'confirm' | 'code' | 'failed';
/** How the search ended: what the API said, or `timeout` (the answer did not come in time). */
export type AddScanOutcome = AddScanStatus | 'timeout';

/** How long the "Permitir" prompt stays on a Samsung TV: the agent waits up to 60 s (`SAMSUNG_PERMISSION_TIMEOUT_SECONDS`). */
export const ALLOW_SECONDS = 60;

/**
 * How long one request of the flow (read the PCs, search, ask for the prompt, pair) may take before giving up: above the
 * 30 s + 2 s the API waits for the PC to search (`NearbyTvsHandler`). Creating the TV is left out: there the passkey
 * waits for the person.
 */
export const ADD_WAIT_MS = 40_000;

/**
 * How long the code on the TV is worth: the PC lets the pairing go after this (`DEFAULT_CODE_SECONDS`), and the phone a
 * little before.
 */
export const ADD_CODE_MS = 180_000;

/**
 * How long the step waits for the PC to show the chosen TV as its own after switching (the connector restarts within
 * 15 s and connects again), and the interval between the searches that check it.
 */
export const ADD_SWITCH_MS = 120_000;
export const ADD_SWITCH_POLL_MS = 3_000;

/**
 * How long each search that checks the switch may take: a search that reaches the connector while it closes stays stuck
 * in the API until its own limit (30 s); that one is cancelled and the step searches again on the connector that came
 * back. The first uses the short limit; each one after an expired limit waits twice as long, up to what the API waits
 * for the PC (30 s + 2 s), because the search of a slow PC takes longer than the short limit.
 */
export const ADD_SWITCH_SCAN_MS = 6_000;
export const ADD_SWITCH_SCAN_MAX_MS = 32_000;

/** The name of each kind of TV when the TV did not say its own. */
export const ADD_KIND_LABELS: Readonly<Record<AddTvKind, string>> = {
  android: 'Android TV',
  samsung: 'Samsung',
  roku: 'Roku',
};

/**
 * How each kind accepts the new control: Android TV shows a code, Samsung asks "Permitir" on the screen and Roku asks
 * nothing (control over the network works without accepting).
 */
export const ADD_KIND_ACCEPT: Readonly<Record<AddTvKind, 'code' | 'allow' | 'none'>> = {
  android: 'code',
  samsung: 'allow',
  roku: 'none',
};

/** The name the TV said; without one, the name of its kind. */
export const ownName = (tv: AddFoundTv): string => tv.name ?? ADD_KIND_LABELS[tv.kind];

/** The on-screen name of each found TV, by `id`: equal names get a number, in `id` order (the same in every search). */
export function foundTvLabels(list: readonly AddFoundTv[]): ReadonlyMap<string, string> {
  const names = new Set(list.map(ownName));
  const labels = new Map<string, string>();
  for (const name of names) {
    const same = list.filter((tv) => ownName(tv) === name).map((tv) => tv.id);
    if (same.length === 1) {
      labels.set(same[0], name);
      continue;
    }
    let number = 0;
    for (const id of same.sort()) {
      // A number that is already the name of another found TV is skipped.
      do number++;
      while (names.has(`${name} ${number}`));
      labels.set(id, `${name} ${number}`);
    }
  }
  return labels;
}
