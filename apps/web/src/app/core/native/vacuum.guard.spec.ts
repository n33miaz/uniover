import { DOCUMENT } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, UrlTree } from '@angular/router';
import { vacuumGuard } from './vacuum.guard';

describe('vacuumGuard', () => {
  const fallback = {} as UrlTree;

  function run(defaultView: object | null) {
    const createUrlTree = vi.fn(() => fallback);
    TestBed.configureTestingModule({
      providers: [
        { provide: DOCUMENT, useValue: { defaultView } },
        { provide: Router, useValue: { createUrlTree } },
      ],
    });

    const result = TestBed.runInInjectionContext(() => vacuumGuard({} as never, {} as never, {} as never));
    return { createUrlTree, result };
  }

  it('allows the route when the native vacuum plugin is available', () => {
    const plugin = { command: vi.fn(() => Promise.resolve({})) };
    const { createUrlTree, result } = run({ Capacitor: { Plugins: { UniOverVacuum: plugin } } });

    expect(result).toBe(true);
    expect(createUrlTree).not.toHaveBeenCalled();
  });

  it.each<[string, object | null]>([
    ['a browser without Capacitor', {}],
    ['an older app without the vacuum plugin', { Capacitor: { Plugins: {} } }],
    ['an app with a plugin missing its command', { Capacitor: { Plugins: { UniOverVacuum: {} } } }],
    ['an app with a non-function command', { Capacitor: { Plugins: { UniOverVacuum: { command: true } } } }],
    ['a document without a window', null],
  ])('redirects to the home route for %s', (_name, defaultView) => {
    const { createUrlTree, result } = run(defaultView);

    expect(result).toBe(fallback);
    expect(createUrlTree).toHaveBeenCalledOnce();
    expect(createUrlTree).toHaveBeenCalledWith(['/']);
  });
});
