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
});
