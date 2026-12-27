import { signal } from '@angular/core';
import { TvStoreWatchdog } from './tv-store-watchdog';
import type { TvWatchdog } from './tv-types';

const REPAIRING = 'Religando o controle da TV (pode levar alguns minutos)';

const entry = (kind: TvWatchdog['kind'], minute = 2): TvWatchdog => ({
  kind,
  severity: 'info',
  detail: '',
  attempts: 1,
  at: new Date(2026, 9, 19, 14, minute).toISOString(),
});

describe('TvStoreWatchdog', () => {
  const currentAccount = signal(true);
  let watchdog: TvStoreWatchdog;

  beforeEach(() => {
    vi.useFakeTimers();
    currentAccount.set(true);
    watchdog = new TvStoreWatchdog(currentAccount);
  });

  afterEach(() => vi.useRealTimers());

  it('has nothing to say before the first event', () => {
    expect(watchdog.entry()).toBeNull();
    expect(watchdog.note()).toBeNull();
  });

  it.each([
    ['repaired', 'controle religado às 14:02'],
    ['recovered', 'controle religado às 14:02'],
    ['repair_failed', 'reparo do controle falhou às 14:02'],
    ['repair_started', REPAIRING],
    ['port_closed', null],
  ] as const)('writes the note of %s', (kind, note) => {
    watchdog.receive(entry(kind));
    expect(watchdog.entry()?.kind).toBe(kind);
    expect(watchdog.note()).toBe(note);
  });

  it('writes no note for an event without a valid time', () => {
    watchdog.receive({ ...entry('repaired'), at: 'not a date' });
    expect(watchdog.note()).toBeNull();
  });

  it('forgets a repair that never ends after five minutes', () => {
    watchdog.receive(entry('repair_started'));
    vi.advanceTimersByTime(5 * 60_000 - 1);
    expect(watchdog.note()).toBe(REPAIRING);
    vi.advanceTimersByTime(1);
    expect(watchdog.entry()).toBeNull();
  });

  it('counts the time again when another repair starts', () => {
    watchdog.receive(entry('repair_started'));
    vi.advanceTimersByTime(4 * 60_000);
    watchdog.receive(entry('repair_started', 6));
    vi.advanceTimersByTime(4 * 60_000);
    expect(watchdog.note()).toBe(REPAIRING);
    vi.advanceTimersByTime(60_000);
    expect(watchdog.note()).toBeNull();
  });

  it('keeps the result of a repair and stops its timer', () => {
    watchdog.receive(entry('repair_started'));
    watchdog.receive(entry('repaired', 3));
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(10 * 60_000);
    expect(watchdog.note()).toBe('controle religado às 14:03');
  });

  it('clears the event and its timer', () => {
    watchdog.receive(entry('repair_started'));
    watchdog.clear();
    expect(watchdog.entry()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('hides what belongs to another account', () => {
    watchdog.receive(entry('repaired'));
    currentAccount.set(false);
    expect(watchdog.entry()).toBeNull();
    expect(watchdog.note()).toBeNull();
  });
});
