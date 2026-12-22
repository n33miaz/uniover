import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { type ScreenPhase } from '../data/screen-connection-state';
import { ScreenPageLoading } from './screen-page-loading';

/** A warm page waiting for the direct channel, with every source writable. */
function setup() {
  const sources = {
    phase: signal<ScreenPhase>('idle'),
    hasFrame: signal(false),
    autoResume: signal(false),
    reopenBlock: signal<string | null>(null),
    idleNotice: signal<string | null>(null),
    canOpen: signal(false),
    warm: signal(true),
    sweepGapMs: signal(400),
    openingPatienceMs: signal(1_000),
  };
  const light = TestBed.runInInjectionContext(() => {
    const created = new ScreenPageLoading(sources);
    created.watchPatience();
    return created;
  });
  TestBed.tick();
  const wait = (ms: number) => {
    vi.advanceTimersByTime(ms);
    TestBed.tick();
  };
  return { sources, light, wait };
}

function lapEnd(light: ScreenPageLoading, target = new EventTarget(), current = target): void {
  light.sweepLap({
    target,
    currentTarget: current,
    animationName: 'ring-sweep-out',
  } as unknown as AnimationEvent);
}

describe('ScreenPageLoading', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('is slow to open only while there is nothing else to tell', () => {
    const { sources, light, wait } = setup();
    wait(1_000);
    expect(light.slowOpen()).toBe(true);

    const reasons: [() => void, () => void][] = [
      [() => sources.phase.set('failed'), () => sources.phase.set('idle')],
      [() => sources.canOpen.set(true), () => sources.canOpen.set(false)],
      [() => sources.idleNotice.set('notice'), () => sources.idleNotice.set(null)],
      [() => sources.reopenBlock.set('block'), () => sources.reopenBlock.set(null)],
    ];
    for (const [apply, undo] of reasons) {
      apply();
      TestBed.tick();
      expect(light.slowOpen()).toBe(false);
      expect(light.loading()).toBe(false);
      undo();
      TestBed.tick();
      wait(1_000);
      expect(light.slowOpen()).toBe(true);
    }
  });

  it('counts the patience time again after the wait is interrupted', () => {
    const { sources, light, wait } = setup();
    wait(600);
    sources.canOpen.set(true);
    TestBed.tick();
    sources.canOpen.set(false);
    TestBed.tick();
    // The first wait would end here.
    wait(600);
    expect(light.slowOpen()).toBe(false);

    wait(400);
    expect(light.slowOpen()).toBe(true);
    sources.canOpen.set(true);
    TestBed.tick();
    sources.canOpen.set(false);
    TestBed.tick();
    expect(light.slowOpen()).toBe(false);
    expect(light.loading()).toBe(true);
  });

  it('ignores a lap that ended on a child of the light', () => {
    const { light } = setup();
    lapEnd(light, new EventTarget(), new EventTarget());
    expect(light.sweepResting()).toBe(false);
  });

  it('rests from the latest lap when two end close together', () => {
    const { light, wait } = setup();
    lapEnd(light);
    wait(300);
    lapEnd(light);
    wait(300);
    expect(light.sweepResting()).toBe(true);
    wait(100);
    expect(light.sweepResting()).toBe(false);
  });

  it('drops the pending rest when destroyed', () => {
    const { light, wait } = setup();
    lapEnd(light);
    light.destroy();
    wait(400);
    expect(light.sweepResting()).toBe(true);
  });
});
