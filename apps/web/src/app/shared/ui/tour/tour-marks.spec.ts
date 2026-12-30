import { TestBed } from '@angular/core/testing';
import { TourMarks, tourKey } from './tour-marks';

describe('TourMarks', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });
  const marks = () => TestBed.inject(TourMarks);

  it('keeps one mark per account and tour', () => {
    expect(marks().start('a', 'tv')).toBe(true);
    expect(localStorage.getItem('uniover.tour.a.tv.v1')).not.toBeNull();
    expect(marks().read('a', 'tv')?.startedAt).toBeTruthy();
    expect(marks().read('b', 'tv')).toBeNull();
    expect(marks().read('a', 'pc')).toBeNull();
  });

  it('only moves forward: seen stays seen', () => {
    marks().start('a', 'tv');
    marks().done('a', 'tv');
    const done = marks().read('a', 'tv');
    expect(done?.doneAt).toBeTruthy();
    marks().start('a', 'tv');
    marks().done('a', 'tv');
    expect(marks().read('a', 'tv')).toEqual(done);
  });

  it('starts and completes a tour at the same time when done is called first', () => {
    marks().done('a', 'tv');

    const mark = marks().read('a', 'tv');
    expect(mark?.startedAt).toBeTruthy();
    expect(mark?.doneAt).toBe(mark?.startedAt);
  });

  it('counts a mark it cannot read as started', () => {
    localStorage.setItem(tourKey('a', 'tv'), '{broken');
    expect(marks().read('a', 'tv')).not.toBeNull();
    expect(marks().read('a', 'tv')?.doneAt).toBeUndefined();
  });

  it('says when the device did not keep the mark, and remembers it for the visit', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(marks().start('a', 'tv')).toBe(false);
    expect(marks().read('a', 'tv')).not.toBeNull();
  });

  it('falls back to the in-memory value when local storage reads throw', () => {
    const tourMarks = marks();
    tourMarks.set('cached', 'remembered');
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });

    expect(tourMarks.get('cached')).toBe('remembered');
    expect(tourMarks.get('uncached')).toBeNull();
  });

  it('remembers a value in memory when storage does not echo it back', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => undefined);
    vi.spyOn(Storage.prototype, 'getItem').mockReturnValue(null);
    const tourMarks = marks();

    expect(tourMarks.set('key', 'value')).toBe(false);
    expect(tourMarks.get('key')).toBe('value');
  });

  it('normalizes valid marks without startedAt', () => {
    localStorage.setItem(tourKey('a', 'tv'), '{}');

    expect(marks().read('a', 'tv')).toEqual({ startedAt: '' });
  });
});
