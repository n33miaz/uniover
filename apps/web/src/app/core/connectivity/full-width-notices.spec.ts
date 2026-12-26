import { createEnvironmentInjector, EnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  DEFAULT_FULL_WIDTH_NOTICES,
  FULL_WIDTH_NOTICES,
  FullWidthNotices,
} from './full-width-notices';

describe('FULL_WIDTH_NOTICES', () => {
  const off: FullWidthNotices = { tvReasonRow: false };

  it('shows the TV reason row, and nothing else, by default', () => {
    expect(TestBed.inject(FULL_WIDTH_NOTICES)).toEqual({ tvReasonRow: true });
  });

  it('provides the exported default without any registration', () => {
    expect(TestBed.inject(FULL_WIDTH_NOTICES)).toBe(DEFAULT_FULL_WIDTH_NOTICES);
  });

  it('accepts an override that turns the row off', () => {
    TestBed.configureTestingModule({
      providers: [{ provide: FULL_WIDTH_NOTICES, useValue: off }],
    });
    expect(TestBed.inject(FULL_WIDTH_NOTICES)).toBe(off);
    expect(DEFAULT_FULL_WIDTH_NOTICES.tvReasonRow).toBe(true);
  });

  it('keeps an override inside the injector that declares it', () => {
    const root = TestBed.inject(EnvironmentInjector);
    const child = createEnvironmentInjector([{ provide: FULL_WIDTH_NOTICES, useValue: off }], root);
    expect(child.get(FULL_WIDTH_NOTICES)).toBe(off);
    expect(root.get(FULL_WIDTH_NOTICES)).toBe(DEFAULT_FULL_WIDTH_NOTICES);
    child.destroy();
  });
});
