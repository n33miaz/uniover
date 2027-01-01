import { DOCUMENT } from '@angular/common';
import { Injector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PrefersReducedMotion } from './prefers-reduced-motion';

type Listener = (event: MediaQueryListEvent) => void;

function mockMatchMedia(matches: boolean) {
  const listeners = new Set<Listener>();
  const query = vi.fn().mockReturnValue({
    matches,
    addEventListener: (_: string, listener: Listener) => listeners.add(listener),
    removeEventListener: (_: string, listener: Listener) => listeners.delete(listener),
  });
  vi.stubGlobal('matchMedia', query);
  return { listeners, query };
}

describe('PrefersReducedMotion', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('starts with what the system asks for', () => {
    const { query } = mockMatchMedia(true);
    expect(TestBed.inject(PrefersReducedMotion).reduced()).toBe(true);
    expect(query).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)');
  });

  it('follows changes and stops listening when destroyed', () => {
    const { listeners } = mockMatchMedia(false);
    const service = TestBed.inject(PrefersReducedMotion);
    expect(service.reduced()).toBe(false);
    listeners.forEach((listener) => listener({ matches: true } as MediaQueryListEvent));
    expect(service.reduced()).toBe(true);
    TestBed.resetTestingModule();
    expect(listeners.size).toBe(0);
  });

  it('assumes motion is fine when the browser cannot tell', () => {
    vi.stubGlobal('matchMedia', undefined);
    expect(TestBed.inject(PrefersReducedMotion).reduced()).toBe(false);
  });

  it('allows motion again when the system stops asking for less', () => {
    const { listeners } = mockMatchMedia(true);
    const service = TestBed.inject(PrefersReducedMotion);
    listeners.forEach((listener) => listener({ matches: false } as MediaQueryListEvent));
    expect(service.reduced()).toBe(false);
  });

  it('keeps the first answer when the media query cannot be watched', () => {
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true }));
    expect(TestBed.inject(PrefersReducedMotion).reduced()).toBe(true);
    expect(() => TestBed.resetTestingModule()).not.toThrow();
  });

  it('assumes motion is fine when the document has no window', () => {
    const injector = Injector.create({
      providers: [PrefersReducedMotion, { provide: DOCUMENT, useValue: { defaultView: null } }],
    });
    expect(injector.get(PrefersReducedMotion).reduced()).toBe(false);
  });
});
