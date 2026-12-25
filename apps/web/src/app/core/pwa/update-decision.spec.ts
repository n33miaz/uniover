import { type UpdateDecision, type UpdateSituation, decideUpdate } from './update-decision';

/** A new worker waits, the screen is open and nobody has touched it for a minute. */
const CALM: UpdateSituation = {
  cause: 'worker',
  newer: true,
  tapOnly: false,
  leaving: false,
  stepRunning: false,
  opening: false,
  guardMs: 0,
  working: false,
  visible: true,
  atPause: false,
  sinceUseMs: 60_000,
  windowBusy: false,
};

const apply = (reason: string) => ({ act: 'apply', reason }) as UpdateDecision;
const never = (reason: string) => ({ act: 'never', reason }) as UpdateDecision;
const wait = (until: string, maxMs: number) => ({ act: 'wait', until, maxMs }) as UpdateDecision;

/**
 * The rule for updating the app. The network is not a fact of it: a version that is ready is already on the device, and one
 * that is not there yet is "nothing newer" until the search finds it.
 */
const TABLE: [situation: string, facts: Partial<UpdateSituation>, decision: UpdateDecision][] = [
  // A new version is ready (or not).
  ['a version is ready and nobody uses the screen', {}, apply('idle')],
  [
    'a version is ready and the screen is hidden',
    { visible: false, sinceUseMs: 0 },
    apply('hidden'),
  ],
  [
    'a version is ready and the person changes screens',
    { atPause: true, sinceUseMs: 0 },
    apply('pause'),
  ],
  [
    'a version is ready and the person leaves the page',
    { leaving: true, visible: false },
    apply('hidden'),
  ],
  ['offline, with the version already on the device', {}, apply('idle')],
  ['offline or online, with no version ready', { newer: false }, never('nothing-newer')],
  ['the first install', { newer: false, visible: false }, never('nothing-newer')],
  ['the notice was asked for on this device', { tapOnly: true }, never('tap-only')],
  // Something is in progress.
  ['a command on its way to a TV or a PC', { working: true }, wait('work-over', 3_000)],
  [
    'the screen of a PC being controlled',
    { working: true, sinceUseMs: 0 },
    wait('work-over', 3_000),
  ],
  [
    'a call that changes data on its way',
    { working: true, atPause: true },
    wait('work-over', 3_000),
  ],
  ['a text being written', { working: true, sinceUseMs: 500 }, wait('work-over', 3_000)],
  ['a text left in a hidden screen', { working: true, visible: false }, wait('work-over', 3_000)],
  [
    'a TV being controlled, between two commands',
    { sinceUseMs: 2_000 },
    wait('screen-idle', 8_000),
  ],
  ['another window in use', { windowBusy: true }, wait('windows-free', 3_000)],
  ['another step of an update running', { stepRunning: true }, wait('step-over', 3_000)],
  // The app is starting.
  ['the page an update brought has no content yet', { opening: true }, wait('step-over', 3_000)],
  [
    'the start finds a newer page',
    { cause: 'entry', atPause: true, sinceUseMs: 0 },
    apply('pause'),
  ],
  [
    'the start finds a newer page, with work',
    { cause: 'entry', atPause: true, working: true },
    never('next-entry'),
  ],
  [
    'the start right after a reload',
    { cause: 'entry', atPause: true, guardMs: 90_000 },
    never('next-entry'),
  ],
  [
    'the page of an update shows nothing',
    { cause: 'blank', opening: true, atPause: true },
    apply('pause'),
  ],
  [
    'the page of an update shows nothing, twice',
    { cause: 'blank', opening: true, guardMs: 1 },
    never('already-tried'),
  ],
  [
    'it shows nothing, with another window open',
    { cause: 'blank', windowBusy: true },
    wait('windows-free', 3_000),
  ],
  // A part of the app is missing after a deploy.
  ['a missing part', { cause: 'missing', atPause: true, sinceUseMs: 0 }, apply('pause')],
  [
    'a missing part, with the notice asked for',
    { cause: 'missing', atPause: true, tapOnly: true },
    apply('pause'),
  ],
  [
    'a missing part, with work',
    { cause: 'missing', atPause: true, working: true },
    wait('work-over', 3_000),
  ],
  [
    'a missing part right after its reload',
    { cause: 'missing', guardMs: 50_000 },
    never('already-tried'),
  ],
  [
    'a missing part while the page leaves',
    { cause: 'missing', leaving: true },
    wait('page-back', 3_000),
  ],
  // A version that failed before, or that another window brought.
  ['a version that failed a moment ago', { guardMs: 100_000 }, wait('guard-over', 100_000)],
  [
    'a version that failed, with the screen hidden',
    { guardMs: 5, visible: false },
    wait('guard-over', 5),
  ],
  ['another window swapped, this one idle', { cause: 'takeover' }, apply('idle')],
  [
    'another window swapped, this one in use',
    { cause: 'takeover', sinceUseMs: 0 },
    wait('screen-idle', 10_000),
  ],
  [
    'another window swapped, this one with work',
    { cause: 'takeover', working: true },
    wait('work-over', 3_000),
  ],
  [
    'another window swapped right after a reload',
    { cause: 'takeover', guardMs: 40_000 },
    wait('guard-over', 40_000),
  ],
  [
    'another window swapped to the version open here',
    { cause: 'takeover', newer: false },
    never('nothing-newer'),
  ],
];

describe('decideUpdate', () => {
  it.each(TABLE)('%s', (_situation, facts, decision) => {
    expect(decideUpdate({ ...CALM, ...facts })).toEqual(decision);
  });

  it('never waits without an end and a longest time, whatever the facts', () => {
    const flags = [
      'newer',
      'tapOnly',
      'leaving',
      'stepRunning',
      'opening',
      'working',
      'visible',
      'atPause',
      'windowBusy',
    ] as const;
    for (const cause of ['worker', 'takeover', 'entry', 'missing', 'blank'] as const)
      for (const guardMs of [0, 120_000])
        for (const sinceUseMs of [0, Infinity])
          for (let bits = 0; bits < 2 ** flags.length; bits++) {
            const facts = Object.fromEntries(
              flags.map((flag, i) => [flag, Boolean(bits & (1 << i))]),
            );
            const decision = decideUpdate({ ...CALM, ...facts, cause, guardMs, sinceUseMs });
            if (decision.act !== 'wait') continue;
            expect(decision.until).toBeTruthy();
            expect(decision.maxMs > 0 && decision.maxMs <= 120_000).toBe(true);
          }
  });
});
