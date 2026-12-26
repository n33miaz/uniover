import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PcAvailability } from '../../core/modules/pc-availability';
import { AccountRole, SessionState } from '../../core/session/session-state';
import { DEFAULT_TOUR_CONFIG, TOUR_CONFIG } from '../../shared/ui/tour/tour-step';
import { offeredTours } from './offered-tours';

/** The rows, the order, the PC of the account and the tours turned off are in tours.page.spec.ts. */
describe('offeredTours', () => {
  const role = signal<AccountRole | null>(null);
  const permissions = signal<readonly string[] | null>(null);

  function tours() {
    TestBed.configureTestingModule({
      providers: [
        { provide: SessionState, useValue: { role, knownPermissions: permissions } },
        { provide: PcAvailability, useValue: { available: signal(true) } },
        { provide: TOUR_CONFIG, useValue: DEFAULT_TOUR_CONFIG },
      ],
    });
    const offered = TestBed.runInInjectionContext(offeredTours);
    return () => offered().map((tour) => tour.module);
  }

  beforeEach(() => {
    role.set('guest');
    permissions.set(null);
  });

  it('gives each tour the address of its module and the name the shell knows it by', () => {
    tours();
    const offered = TestBed.runInInjectionContext(offeredTours)();
    expect(offered.map(({ module, glyph, link, area }) => [module, glyph, link, area])).toEqual([
      ['tv', 'tv', '/tv', 'tv'],
      ['pc', 'desktop', '/pc', 'pc'],
      ['training', 'dumbbell', '/treino', 'treino'],
    ]);
  });

  it('offers every tour while the role or the permissions are not known', () => {
    const modules = tours();
    expect(modules()).toEqual(['tv', 'pc', 'training']);
    role.set(null);
    permissions.set([]);
    expect(modules()).toEqual(['tv', 'pc', 'training']);
  });

  it('follows the permissions of a guest as they change', () => {
    const modules = tours();
    permissions.set([]);
    expect(modules()).toEqual([]);
    permissions.set(['module:pc', 'module:unknown']);
    expect(modules()).toEqual(['pc']);
    permissions.set(['module:training', 'module:tv']);
    expect(modules()).toEqual(['tv', 'training']);
  });
});
