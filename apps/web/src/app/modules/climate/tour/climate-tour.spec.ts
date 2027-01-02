import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { SessionState } from '../../../core/session/session-state';
import { DEFAULT_TOUR_CONFIG } from '../../../shared/ui/tour/tour-step';
import { TourService } from '../../../shared/ui/tour/tour.service';
import { NO_LIMITS, cools, heats, makeUnit } from '../climate-test-kit';
import type { ClimateUnit } from '../climate-types';
import { ClimatePage } from '../climate.page';
import { CLIMATE_TOUR } from './climate-tour';

describe('Climate tour', () => {
  let http: HttpTestingController;
  let harness: RouterTestingHarness;

  const tick = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
    harness.detectChanges();
  };
  const answer = async (units: readonly ClimateUnit[], connection = 'ok') => {
    http.expectOne('/api/v1/climate/units').flush({ connection, units });
    await tick();
  };
  const mount = async () => {
    harness = await RouterTestingHarness.create('/ar');
  };
  async function open(units: readonly ClimateUnit[], connection = 'ok') {
    await mount();
    await answer(units, connection);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    // jsdom has no layout: what is in the document counts as drawn.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 9, 9));
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'ar', component: ClimatePage }]),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    TestBed.inject(SessionState).setUser({
      id: 'climate-tour-account',
      email: 'u@example.com',
      displayName: 'U',
      role: 'owner',
    });
  });
  afterEach(() => {
    harness?.fixture.destroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  const ready = () => document.querySelector(CLIMATE_TOUR.ready) !== null;
  /** The steps whose control the screen really drew. */
  const steps = () =>
    CLIMATE_TOUR.steps.filter((s) => document.querySelector(s.anchor!)).map((s) => s.id);

  it('has the four steps, each one with a control to point at', () => {
    expect(CLIMATE_TOUR.steps.map((s) => [s.id, s.title, s.text])).toEqual([
      ['name', 'Seu ar', 'Toque no nome para trocar de ar.'],
      ['degrees', 'Temperatura', 'Com o ar ligado, gire o anel para mudar os graus.'],
      ['modes', 'Modo', 'Com o ar ligado, toque em um modo para trocar.'],
      ['power', 'Ligar e desligar', 'O botão de energia do ar fica aqui em cima.'],
    ]);
    expect(CLIMATE_TOUR.steps.every((s) => s.anchor && s.art)).toBe(true);
  });

  it('opens on the first visit, and not on the next one', async () => {
    const tours = TestBed.inject(TourService);
    await open([makeUnit('Sala'), makeUnit('Quarto')]);
    tours.visit(CLIMATE_TOUR);
    TestBed.tick();
    await tick(DEFAULT_TOUR_CONFIG.delayMs);
    expect(tours.open()?.steps.map((s) => s.id)).toEqual(['name', 'degrees', 'modes', 'power']);
    tours.close();

    tours.visit(null);
    TestBed.tick();
    tours.visit(CLIMATE_TOUR);
    TestBed.tick();
    await tick(5000);
    expect(tours.open()).toBeNull();
  });

  it.each([
    ['one unit', [makeUnit('Sala')], ['degrees', 'modes', 'power']],
    [
      'a unit that is off',
      [makeUnit('Sala', { state: { power: false } })],
      ['degrees', 'modes', 'power'],
    ],
    ['a unit in the fan mode', [makeUnit('Sala', { state: { mode: 'fan' } })], ['modes', 'power']],
    [
      'a mode that takes no temperature',
      [makeUnit('Sala', { state: { mode: 'dry' }, can: NO_LIMITS })],
      ['modes', 'power'],
    ],
    ['a unit that tells its controls', [cools()], ['degrees', 'modes', 'power']],
    [
      'degrees the unit refuses now',
      [{ ...heats(), can: { ...heats().can, min: 16, max: 30, step: 1 } }],
      ['modes', 'power'],
    ],
    ['a single mode', [makeUnit('Sala', { can: { modes: ['cool'] } })], ['degrees', 'power']],
  ] as const)('points only at what is true with %s', async (_, units, expected) => {
    await open(units);
    expect(ready()).toBe(true);
    expect(steps()).toEqual(expected);
  });

  it('waits for the first reading', async () => {
    await mount();
    expect(ready()).toBe(false);
    await answer([makeUnit('Sala')]);
    expect(ready()).toBe(true);
  });

  it.each([
    ['no account of the brand', [], 'none'],
    ['no unit', [], 'ok'],
    ['a unit without connection', [makeUnit('Sala', { online: false })], 'ok'],
    ['a notice on the screen', [makeUnit('Sala')], 'busy'],
  ])('waits with %s', async (_, units, connection) => {
    await open(units, connection);
    expect(ready()).toBe(false);
  });
});
