import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ClimateAvailability } from '../../core/modules/climate-availability';
import { PcAvailability } from '../../core/modules/pc-availability';
import { VacuumAvailability } from '../../core/modules/vacuum-availability';
import { AccountRole, SessionState } from '../../core/session/session-state';
import { DEFAULT_TOUR_CONFIG, TOUR_CONFIG } from '../../shared/ui/tour/tour-step';
import { offeredTours } from './offered-tours';

/** The rows, the order, the PC of the account and the tours turned off are in tours.page.spec.ts. */
describe('offeredTours', () => {
  const role = signal<AccountRole | null>(null);
  const permissions = signal<readonly string[] | null>(null);
  const climate = signal(false);
  const byPc = signal(false);
  const win = window as { Capacitor?: unknown };
  /** The app of a phone that reaches the robots. */
  const installVacuum = () =>
    (win.Capacitor = { Plugins: { UniOverVacuum: { command: vi.fn() } } });

  function tours() {
    TestBed.configureTestingModule({
      providers: [
        { provide: SessionState, useValue: { role, knownPermissions: permissions } },
        { provide: PcAvailability, useValue: { available: signal(true) } },
        { provide: ClimateAvailability, useValue: { available: climate } },
        { provide: VacuumAvailability, useValue: { available: byPc } },
        { provide: TOUR_CONFIG, useValue: DEFAULT_TOUR_CONFIG },
      ],
    });
    const offered = TestBed.runInInjectionContext(offeredTours);
    return () => offered().map((tour) => tour.module);
  }

  beforeEach(() => {
    role.set('guest');
    permissions.set(null);
    climate.set(false);
    byPc.set(false);
  });
  afterEach(() => delete win.Capacitor);

  it('gives each tour the address of its module and the name the shell knows it by', () => {
    climate.set(true);
    installVacuum();
    tours();
    const offered = TestBed.runInInjectionContext(offeredTours)();
    expect(offered.map(({ module, glyph, link, area }) => [module, glyph, link, area])).toEqual([
      ['tv', 'tv', '/tv', 'tv'],
      ['pc', 'desktop', '/pc', 'pc'],
      ['training', 'dumbbell', '/treino', 'treino'],
      ['climate', 'climate', '/ar', 'ar'],
      ['vacuum', 'vacuum', '/aspirador', 'aspirador'],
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

  it('lists the air and the vacuum only where they exist', () => {
    const modules = tours();
    role.set('owner');
    expect(modules()).toEqual(['tv', 'pc', 'training']);
    climate.set(true);
    expect(modules()).toEqual(['tv', 'pc', 'training', 'climate']);
  });

  it('lists the vacuum in the app that reaches it', () => {
    installVacuum();
    role.set('owner');
    expect(tours()()).toEqual(['tv', 'pc', 'training', 'vacuum']);
  });

  it('lists the vacuum in a browser once the account has a robot', () => {
    role.set('owner');
    const modules = tours();
    byPc.set(true);
    expect(modules()).toEqual(['tv', 'pc', 'training', 'vacuum']);
  });

  it('hides the air and the vacuum from a guest without their permission', () => {
    climate.set(true);
    installVacuum();
    permissions.set(['module:tv']);
    const modules = tours();
    expect(modules()).toEqual(['tv']);
    permissions.set(['module:climate']);
    expect(modules()).toEqual(['climate']);
    permissions.set(['module:vacuum']);
    expect(modules()).toEqual(['vacuum']);
  });
});
