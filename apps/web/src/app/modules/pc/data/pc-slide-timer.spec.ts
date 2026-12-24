import { TestBed } from '@angular/core/testing';
import { PcSlideTimerState } from './pc-slide-timer';

describe('PcSlideTimerState', () => {
  const START = new Date('2026-01-15T10:00:00Z').getTime();
  let state: PcSlideTimerState;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: START });
    state = TestBed.inject(PcSlideTimerState);
  });

  afterEach(() => vi.useRealTimers());

  const clockAt = (ms: number) => vi.setSystemTime(START + ms);

  it('is stopped at zero until it is started, whatever the clock says', () => {
    expect(state.running()).toBe(false);
    expect(state.elapsedMs()).toBe(0);
    clockAt(60_000);
    expect(state.elapsedMs()).toBe(0);
    expect(state.elapsedMs(START + 120_000)).toBe(0);
  });

  it('counts from the moment it starts, to the millisecond', () => {
    clockAt(5_000);
    state.toggle();
    expect(state.running()).toBe(true);
    expect(state.elapsedMs()).toBe(0);
    clockAt(5_001);
    expect(state.elapsedMs()).toBe(1);
    clockAt(3_605_000);
    expect(state.elapsedMs()).toBe(3_600_000);
  });

  it('counts up to the given instant instead of the current clock', () => {
    state.toggle();
    clockAt(9_000);
    expect(state.elapsedMs(START + 2_500)).toBe(2_500);
    expect(state.elapsedMs()).toBe(9_000);
  });

  it('holds the time while stopped and adds to it after each start', () => {
    state.toggle();
    clockAt(1_500);
    state.toggle();
    expect(state.running()).toBe(false);
    clockAt(10_000);
    expect(state.elapsedMs()).toBe(1_500);

    state.toggle();
    expect(state.elapsedMs()).toBe(1_500);
    clockAt(12_000);
    state.toggle();
    expect(state.elapsedMs()).toBe(3_500);

    clockAt(20_000);
    state.toggle();
    clockAt(20_250);
    expect(state.elapsedMs()).toBe(3_750);
  });

  it('adds nothing when it starts and stops at the same instant', () => {
    state.toggle();
    state.toggle();
    expect(state.running()).toBe(false);
    expect(state.elapsedMs()).toBe(0);
  });

  it('never loses counted time when the clock goes back', () => {
    state.toggle();
    clockAt(4_000);
    state.toggle();
    state.toggle();
    clockAt(1_000);
    expect(state.elapsedMs()).toBe(4_000);
    state.toggle();
    expect(state.elapsedMs()).toBe(4_000);
  });

  it('reset while running stops it at zero and the next start counts from there', () => {
    state.toggle();
    clockAt(3_000);
    state.reset();
    expect(state.running()).toBe(false);
    expect(state.elapsedMs()).toBe(0);
    clockAt(8_000);
    expect(state.elapsedMs()).toBe(0);

    state.toggle();
    clockAt(8_700);
    expect(state.elapsedMs()).toBe(700);
  });

  it('reset while stopped drops the held time, and again changes nothing', () => {
    state.toggle();
    clockAt(3_000);
    state.toggle();
    state.reset();
    expect(state.running()).toBe(false);
    expect(state.elapsedMs()).toBe(0);
    state.reset();
    expect(state.running()).toBe(false);
    expect(state.elapsedMs()).toBe(0);
  });

  it('is one timer for the whole app', () => {
    state.toggle();
    clockAt(2_000);
    const again = TestBed.inject(PcSlideTimerState);
    expect(again.running()).toBe(true);
    expect(again.elapsedMs()).toBe(2_000);
  });
});
