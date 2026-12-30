import { TestBed } from '@angular/core/testing';
import { TV_QUICK_LIGHT } from './quick-light';

describe('TV_QUICK_LIGHT', () => {
  it('provides the root default timings', () => {
    TestBed.configureTestingModule({});

    expect(TestBed.inject(TV_QUICK_LIGHT)).toEqual({
      showMs: 60,
      growMs: 120,
      holdMs: 60,
      fadeMs: 180,
    });
  });

  it('uses custom timings when the token is overridden', () => {
    const customTimings = { showMs: 10, growMs: 20, holdMs: 30, fadeMs: 40 };
    TestBed.configureTestingModule({
      providers: [{ provide: TV_QUICK_LIGHT, useValue: customTimings }],
    });

    expect(TestBed.inject(TV_QUICK_LIGHT)).toBe(customTimings);
  });
});
