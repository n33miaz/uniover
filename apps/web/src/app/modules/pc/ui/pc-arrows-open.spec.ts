import { TestBed } from '@angular/core/testing';
import { PC_ARROWS_OPEN_KEY, PcArrowsOpen } from './pc-arrows-open';

describe('PcArrowsOpen', () => {
  const state = () => {
    const open = TestBed.inject(PcArrowsOpen);
    return [open.isOpen('mouse'), open.isOpen('screen')];
  };

  beforeEach(() => localStorage.removeItem(PC_ARROWS_OPEN_KEY));
  afterEach(() => localStorage.removeItem(PC_ARROWS_OPEN_KEY));

  it('starts closed on both tabs', () => {
    expect(state()).toEqual([false, false]);
  });

  it.each([
    ['mouse', [true, false]],
    ['screen', [false, true]],
  ] as const)('remembers the %s on the device, apart from the other tab', (place, kept) => {
    TestBed.inject(PcArrowsOpen).set(place, true);
    expect(state()).toEqual(kept);
    TestBed.resetTestingModule();
    expect(state()).toEqual(kept);
    TestBed.inject(PcArrowsOpen).set(place, false);
    TestBed.resetTestingModule();
    expect(state()).toEqual([false, false]);
  });

  it.each(['{', '7', 'null', '{"mouse":1,"screen":"yes"}'])(
    'ignores a damaged value (%s)',
    (stored) => {
      localStorage.setItem(PC_ARROWS_OPEN_KEY, stored);
      expect(state()).toEqual([false, false]);
    },
  );
});
