import { Injector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FakeRuntime } from '../../../core/offline-queue/queue-test-kit';
import { QUEUE_RUNTIME } from '../../../core/offline-queue/queue-ports';
import { CurrentDay } from './current-day';

const HOUR = 3_600_000;

describe('CurrentDay', () => {
  let runtime: FakeRuntime;
  let zone: string;
  let visibility: DocumentVisibilityState;

  beforeEach(() => {
    runtime = new FakeRuntime();
    runtime.time = Date.parse('2025-10-11T22:00:00Z');
    zone = 'UTC';
    visibility = 'visible';
    const resolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (
      this: Intl.DateTimeFormat,
    ) {
      return { ...resolvedOptions.call(this), timeZone: zone };
    });
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
    TestBed.configureTestingModule({ providers: [{ provide: QUEUE_RUNTIME, useValue: runtime }] });
  });

  afterEach(() => vi.restoreAllMocks());

  /** The injector of one screen: leaving the screen destroys it. */
  function open() {
    const screen = Injector.create({
      providers: [CurrentDay],
      parent: TestBed.inject(Injector),
    });
    return { day: screen.get(CurrentDay), leave: () => screen.destroy() };
  }

  it('keeps the day when midnight passes in the background, until the screen is visible again', () => {
    const { day } = open();
    visibility = 'hidden';

    runtime.advance(3 * HOUR);
    expect(day.today()).toBe('2025-10-11');

    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    expect(day.today()).toBe('2025-10-12');
  });

  it.each(['focus', 'pageshow'])('reads the clock again on %s', (event) => {
    const { day } = open();
    // The device slept: the clock moved and no timer ran.
    runtime.time += 26 * HOUR;
    expect(day.today()).toBe('2025-10-11');

    window.dispatchEvent(new Event(event));

    expect(day.today()).toBe('2025-10-13');
  });

  it('follows a change of time zone and turns at midnight there', () => {
    runtime.time = Date.parse('2025-10-12T00:30:00Z');
    const { day } = open();
    expect(day.today()).toBe('2025-10-12');

    // 21:30 of the day before.
    zone = 'America/Sao_Paulo';
    window.dispatchEvent(new Event('focus'));
    expect(day.today()).toBe('2025-10-11');

    runtime.advance(2.5 * HOUR - 1);
    expect(day.today()).toBe('2025-10-11');
    runtime.advance(1);
    expect(day.today()).toBe('2025-10-12');
  });

  it('stops following the clock once the screen is gone, and reads it anew on the next one', () => {
    const { day, leave } = open();
    leave();

    runtime.advance(3 * HOUR);
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('pageshow'));

    expect(day.today()).toBe('2025-10-11');
    expect(runtime.activeTimers).toBe(0);
    expect(open().day.today()).toBe('2025-10-12');
  });
});
