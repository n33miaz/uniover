import { DOCUMENT } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, UrlTree } from '@angular/router';
import { VacuumAvailability } from '../modules/vacuum-availability';
import { vacuumGuard } from './vacuum.guard';

describe('vacuumGuard', () => {
  const fallback = {} as UrlTree;

  /** What the account has, known only after the question is answered. */
  function run(defaultView: object | null, robot = false) {
    let answered = false;
    const ask = vi.fn(async () => {
      await Promise.resolve();
      answered = true;
    });
    const createUrlTree = vi.fn(() => fallback);
    TestBed.configureTestingModule({
      providers: [
        { provide: DOCUMENT, useValue: { defaultView } },
        { provide: Router, useValue: { createUrlTree } },
        { provide: VacuumAvailability, useValue: { ask, available: () => answered && robot } },
      ],
    });

    const result = TestBed.runInInjectionContext(() =>
      vacuumGuard({} as never, {} as never, {} as never),
    );
    return { ask, createUrlTree, result };
  }

  it('allows the route when the native vacuum plugin is available, asking nothing', async () => {
    const plugin = { command: vi.fn(() => Promise.resolve({})) };
    const { ask, createUrlTree, result } = run({
      Capacitor: { Plugins: { UniOverVacuum: plugin } },
    });

    await expect(Promise.resolve(result)).resolves.toBe(true);
    expect(ask).not.toHaveBeenCalled();
    expect(createUrlTree).not.toHaveBeenCalled();
  });

  it('allows a browser once the account is found to have a robot', async () => {
    const { ask, createUrlTree, result } = run({}, true);

    await expect(Promise.resolve(result)).resolves.toBe(true);
    expect(ask).toHaveBeenCalledOnce();
    expect(createUrlTree).not.toHaveBeenCalled();
  });

  it.each<[string, object | null]>([
    ['a browser without Capacitor', {}],
    ['an older app without the vacuum plugin', { Capacitor: { Plugins: {} } }],
    ['an app with a plugin missing its command', { Capacitor: { Plugins: { UniOverVacuum: {} } } }],
    [
      'an app with a non-function command',
      { Capacitor: { Plugins: { UniOverVacuum: { command: true } } } },
    ],
    ['a document without a window', null],
  ])('redirects to the home route for %s without a robot', async (_name, defaultView) => {
    const { createUrlTree, result } = run(defaultView);

    await expect(Promise.resolve(result)).resolves.toBe(fallback);
    expect(createUrlTree).toHaveBeenCalledOnce();
    expect(createUrlTree).toHaveBeenCalledWith(['/']);
  });
});
