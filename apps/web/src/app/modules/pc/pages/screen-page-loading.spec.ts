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
    reconnecting: signal(false),
    refusal: signal<string | null>(null),
    canOpen: signal(false),
    warm: signal(true),
    reducedMotion: signal(false),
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

  it('shows the light first and says it is unavailable only past the patience time', () => {
    const { light, wait } = setup();
    wait(999);
    expect(light.unavailable()).toBe(false);
    expect(light.lit()).toBe(true);
    wait(1);
    expect(light.unavailable()).toBe(true);
    // The channel may stay away for hours: the light does not go round all that time.
    expect(light.lit()).toBe(false);
  });

  it.each<[string, (sources: ReturnType<typeof setup>['sources']) => void]>([
    ['failed', (s) => s.phase.set('failed')],
    ['stopped', (s) => s.phase.set('stopped')],
    ['locked', (s) => s.phase.set('locked')],
    ['asked again', (s) => s.reconnecting.set(true)],
    ['refused', (s) => s.refusal.set('text')],
  ])('is unavailable at once when the first try was %s, until an image comes', (_name, end) => {
    const { sources, light } = setup();
    end(sources);
    TestBed.tick();
    expect(light.unavailable()).toBe(true);

    sources.refusal.set(null);
    sources.reconnecting.set(false);
    sources.phase.set('connecting');
    TestBed.tick();
    expect(light.unavailable()).toBe(true);
    expect(light.lit()).toBe(true);

    sources.phase.set('live');
    sources.hasFrame.set(true);
    TestBed.tick();
    expect(light.unavailable()).toBe(false);
    expect(light.shown()).toBe(false);
  });

  it('tells the state to a screen reader, except what a note or the image already says', () => {
    const { sources, light, wait } = setup();
    expect(light.status()).toBe('Abrindo a tela do PC');
    wait(1_000);
    expect(light.status()).toBe('A tela do PC não abriu. O app continua tentando.');
    sources.phase.set('stopped');
    expect(light.status()).toBe('A tela foi encerrada no PC.');
    sources.refusal.set('text');
    expect(light.status()).toBe('');
    sources.refusal.set(null);
    sources.hasFrame.set(true);
    expect(light.status()).toBe('');
  });

  it('gives a whole lap to a tap, even with the image there at once', () => {
    const { sources, light, wait } = setup();
    wait(1_000);
    expect(light.sweeping()).toBe(false);
    light.tapped();
    sources.hasFrame.set(true);
    TestBed.tick();
    expect(light.shown()).toBe(true);
    expect(light.sweeping()).toBe(true);
    lapEnd(light);
    expect(light.shown()).toBe(false);
  });

  it('a tap in the middle of a lap gets the next one whole', () => {
    const { sources, light, wait } = setup();
    expect(light.sweeping()).toBe(true);
    light.tapped();
    light.tapped();
    sources.hasFrame.set(true);
    TestBed.tick();
    lapEnd(light);
    expect(light.shown()).toBe(true);
    wait(400);
    expect(light.sweeping()).toBe(true);
    lapEnd(light);
    expect(light.shown()).toBe(false);
  });

  it('owes no lap with reduced motion, where none would end', () => {
    const { sources, light } = setup();
    sources.reducedMotion.set(true);
    light.tapped();
    sources.hasFrame.set(true);
    expect(light.shown()).toBe(false);
  });

  it('ignores a lap that ended on a child of the light', () => {
    const { light } = setup();
    lapEnd(light, new EventTarget(), new EventTarget());
    expect(light.sweeping()).toBe(true);
  });

  it('rests from the latest lap when two end close together', () => {
    const { light, wait } = setup();
    lapEnd(light);
    wait(300);
    lapEnd(light);
    wait(300);
    expect(light.sweeping()).toBe(false);
    wait(100);
    expect(light.sweeping()).toBe(true);
  });

  it('drops the pending rest when destroyed', () => {
    const { light, wait } = setup();
    lapEnd(light);
    light.destroy();
    wait(400);
    expect(light.sweeping()).toBe(false);
  });
});
