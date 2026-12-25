import { TestBed } from '@angular/core/testing';
import { PC_SWITCH_AWAY, PcSwitchAway } from './switch-away';

const BACK_MS = 1_000;

describe('PcSwitchAway', () => {
  let place: PcSwitchAway;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    place = TestBed.inject(PcSwitchAway);
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
  });

  /** A finger that lands, moves and leaves. */
  const drag = () => {
    place.touched();
    place.moved();
    place.released();
  };

  it('a movement hides the switch, and it stays away for as long as the finger is there', () => {
    place.touched();
    expect(place.away()).toBe(false);
    place.moved();
    expect(place.away()).toBe(true);
    vi.advanceTimersByTime(BACK_MS * 10);
    expect(place.away()).toBe(true);
  });

  it('a touch without movement leaves it in its place', () => {
    place.touched();
    place.released();
    expect(place.away()).toBe(false);
    vi.advanceTimersByTime(BACK_MS);
    expect(place.away()).toBe(false);
  });

  it('comes back softly after the wait, and not before', () => {
    drag();
    vi.advanceTimersByTime(BACK_MS - 1);
    expect(place.away()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(place.away()).toBe(false);
    expect(place.atOnce()).toBe(false);
  });

  it('the wait is an option', () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{ provide: PC_SWITCH_AWAY, useValue: { backMs: 50 } }],
    });
    place = TestBed.inject(PcSwitchAway);
    drag();
    vi.advanceTimersByTime(49);
    expect(place.away()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(place.away()).toBe(false);
  });

  it('a new touch inside the wait, even a tap, keeps it away and starts the wait again at its end', () => {
    drag();
    vi.advanceTimersByTime(BACK_MS - 1);
    place.touched();
    vi.advanceTimersByTime(BACK_MS * 3);
    expect(place.away()).toBe(true);
    place.released();
    vi.advanceTimersByTime(BACK_MS - 1);
    expect(place.away()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(place.away()).toBe(false);
  });

  it('show brings it back at once, in the middle of a movement too, and leaves no wait behind', () => {
    drag();
    place.show();
    expect(place.away()).toBe(false);
    expect(place.atOnce()).toBe(true);
    place.touched();
    place.moved();
    expect(place.away()).toBe(true);
    expect(place.atOnce()).toBe(false);
    vi.advanceTimersByTime(BACK_MS * 2);
    expect(place.away()).toBe(true);
  });

  it('while something needs it on show it comes back at once and no movement hides it', () => {
    place.touched();
    place.moved();
    place.hold(true);
    expect(place.away()).toBe(false);
    expect(place.atOnce()).toBe(true);
    place.moved();
    expect(place.away()).toBe(false);
    place.hold(false);
    expect(place.away()).toBe(false);
    place.moved();
    expect(place.away()).toBe(true);
  });
});
