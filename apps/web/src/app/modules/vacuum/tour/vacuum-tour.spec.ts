import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { SessionState } from '../../../core/session/session-state';
import { DEFAULT_TOUR_CONFIG } from '../../../shared/ui/tour/tour-step';
import { TourService } from '../../../shared/ui/tour/tour.service';
import { createFakeVacuumPlugin, nativeError, type FakeVacuumPlugin } from '../fake-vacuum-plugin';
import { CLEANING, robotControls } from '../vacuum-test-kit';
import { VacuumPage } from '../vacuum.page';
import { VACUUM_TOUR } from './vacuum-tour';

const ROOM = { id: 'n1', family: 'tuya', name: 'Smart 700' };
const OTHER = { id: 'n2', family: 'tuya', name: 'Smart 900' };
const ROUTES = [{ path: 'aspirador', component: VacuumPage }];

describe('Vacuum tour', () => {
  let app: FakeVacuumPlugin;
  let harness: RouterTestingHarness;

  const tick = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
    harness.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    harness.detectChanges();
  };
  const plug = (...units: (typeof ROOM)[]) => {
    app = createFakeVacuumPlugin(...units);
    app.install();
  };
  async function show() {
    harness = await RouterTestingHarness.create('/aspirador');
    await tick();
  }

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    // jsdom has no layout: what is in the document counts as drawn.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 9, 9));
    TestBed.configureTestingModule({ providers: [provideRouter(ROUTES)] });
    TestBed.inject(SessionState).setUser({
      id: 'vacuum-tour-account',
      email: 'u@example.com',
      displayName: 'U',
      role: 'owner',
    });
  });
  afterEach(() => {
    harness?.fixture.destroy();
    app?.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  const ready = () => document.querySelector(VACUUM_TOUR.ready) !== null;
  /** The steps whose control the screen really drew. */
  const steps = () =>
    VACUUM_TOUR.steps.filter((s) => document.querySelector(s.anchor!)).map((s) => s.id);

  it('has the four steps, each one with a control to point at', () => {
    expect(VACUUM_TOUR.steps.map((s) => [s.id, s.title, s.text])).toEqual([
      ['name', 'Seu robô', 'Toque no nome para trocar de robô.'],
      ['state', 'Como ele está', 'O anel mostra o que o robô faz e a bateria.'],
      ['keys', 'Limpar e voltar', 'Comece ou pause a limpeza, ou mande o robô para a base.'],
      ['adjust', 'Do seu jeito', 'Toque em uma linha para ajustar a limpeza.'],
    ]);
    expect(VACUUM_TOUR.steps.every((s) => s.anchor)).toBe(true);
    // The ring only shows: a gesture beside it would ask for a touch that does nothing.
    expect(VACUUM_TOUR.steps.filter((s) => !s.art).map((s) => s.id)).toEqual(['state']);
  });

  it('opens on the first visit, and not on the next one', async () => {
    const tours = TestBed.inject(TourService);
    plug(ROOM, OTHER);
    await show();
    tours.visit(VACUUM_TOUR);
    TestBed.tick();
    await tick(DEFAULT_TOUR_CONFIG.delayMs);
    expect(tours.open()?.steps.map((s) => s.id)).toEqual(['name', 'state', 'keys', 'adjust']);
    tours.close();

    tours.visit(null);
    TestBed.tick();
    tours.visit(VACUUM_TOUR);
    TestBed.tick();
    await tick(5000);
    expect(tours.open()).toBeNull();
  });

  it.each([
    ['one robot', {}, ['state', 'keys', 'adjust']],
    ['one that cleans', CLEANING, ['state', 'keys', 'adjust']],
    ['no battery told', { battery: undefined }, ['keys', 'adjust']],
    ['no way back to the base', { dock: undefined }, ['state', 'adjust']],
    ['nothing to adjust', { suction: undefined, water: undefined }, ['state', 'keys']],
  ])('points only at what is true with %s', async (_, values, expected) => {
    plug(ROOM);
    app.state.mockResolvedValue({ controls: robotControls(values) });
    await show();
    expect(ready()).toBe(true);
    expect(steps()).toEqual(expected);
  });

  it('waits while the robot is read, and while it does not answer', async () => {
    plug(ROOM);
    let refuse!: (error: unknown) => void;
    app.state.mockReturnValue(new Promise((_, reject) => (refuse = reject)));
    await show();
    expect(ready()).toBe(false);
    refuse(nativeError('offline'));
    await tick();
    expect(ready()).toBe(false);
  });

  it('waits without a robot, and while the robot has an error', async () => {
    plug();
    await show();
    expect(ready()).toBe(false);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [provideRouter(ROUTES)] });
    plug(ROOM);
    app.state.mockResolvedValue({ controls: robotControls({ error: 'leftWheelUp' }) });
    await show();
    expect(document.querySelector('app-vacuum-page .notice')).not.toBeNull();
    expect(ready()).toBe(false);
  });
});
