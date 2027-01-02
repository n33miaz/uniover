import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SessionState } from '../../core/session/session-state';
import { allQuick, cools, fourWays, heats, makeUnit, withControl } from './climate-test-kit';
import { ClimatePage } from './climate.page';
import type { ClimateUnit } from './climate-types';

const UNITS = '/api/v1/climate/units';

describe('the quick keys of the climate page', () => {
  let http: HttpTestingController;
  let fixture: ReturnType<typeof TestBed.createComponent<ClimatePage>>;
  let el: HTMLElement;

  const tick = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
  };
  const clean = (node: Element | null | undefined) =>
    node?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
  const keys = () => [...el.querySelectorAll<HTMLButtonElement>('app-climate-quick .quick-key')];
  const names = () => keys().map((key) => key.getAttribute('aria-label'));
  const key = (name: string) => keys().find((one) => one.getAttribute('aria-label') === name)!;
  const state = (unit: string) => http.expectOne(`${UNITS}/${encodeURIComponent(unit)}/state`);

  async function open(...units: readonly ClimateUnit[]) {
    fixture = TestBed.createComponent(ClimatePage);
    el = fixture.nativeElement;
    fixture.detectChanges();
    http.expectOne(UNITS).flush({ connection: 'ok', units });
    await tick();
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 18, 22, 0));
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    TestBed.inject(SessionState).setUser({
      id: 'conta',
      email: 'conta@example.com',
      displayName: 'Conta',
      role: 'owner',
    });
  });
  afterEach(() => {
    fixture.destroy();
    // "Mais" reads the energy, which is not what is tested here.
    http.match('/api/v1/climate/energy');
    http.verify();
    vi.useRealTimers();
    localStorage.clear();
  });

  it('has one key for each useful function of the unit, and the rest stays in "Mais"', async () => {
    await open(allQuick());
    expect(names()).toEqual([
      'Sobe e Desce',
      'De Lado a Lado',
      'Econômico, modo Eco',
      'Dormir 1 h',
      'Timer para desligar',
      'Luz do Visor',
    ]);
    el.querySelector<HTMLButtonElement>('[aria-label="Mais opções"]')!.click();
    await tick();
    expect([...el.querySelectorAll('dialog .ui-row-title')].map(clean)).toEqual([
      'Ligar em',
      'Filtro',
      'Umidade',
      'Compartilhar',
    ]);
  });

  it('a cooling only unit shows no heat', async () => {
    await open(cools());
    expect([...el.querySelectorAll('.modes button')].map(clean)).toEqual(['Frio', 'Seco', 'Vento']);
  });

  it('a unit without swing shows no swing key', async () => {
    await open(cools());
    expect(el.querySelector('app-climate-quick')).toBeNull();
    fixture.destroy();
    await open(fourWays(true));
    expect(names()).toEqual(['Econômico, modo Eco', 'Timer para desligar']);
  });

  it('a blocked function says why', async () => {
    await open(fourWays(false));
    const eco = key('Econômico, modo Eco');
    expect(eco.getAttribute('aria-disabled')).toBe('true');
    const reason = el.querySelector(`#${eco.getAttribute('aria-describedby')}`);
    expect(clean(reason)).toBe('Ligue o ar');
    eco.click();
    await tick();
    expect(clean(el.querySelector('.strip .told'))).toBe('Econômico: Ligue o ar');
    http.expectNone(`${UNITS}/Loja/state`);
    // The reason leaves by itself.
    await tick(5000);
    expect(el.querySelector('.strip .told')).toBeNull();
  });

  it('turns a function on with one touch, and back when the unit refuses', async () => {
    await open(heats());
    expect(key('Sobe e Desce').getAttribute('aria-pressed')).toBe('false');
    key('Sobe e Desce').click();
    await tick();
    expect(key('Sobe e Desce').getAttribute('aria-pressed')).toBe('true');
    const request = state('Quarto');
    expect(request.request.body).toEqual({ set: { swingVertical: true } });
    request.flush(
      { type: 'https://uniover.app/problems/climate-not-supported' },
      { status: 422, statusText: 'x' },
    );
    await tick();
    expect(key('Sobe e Desce').getAttribute('aria-pressed')).toBe('false');
    expect(clean(el.querySelector('.strip [role=alert]'))).toBe('Este ar não aceita esse ajuste.');
  });

  it('opens the sheet of a timer and shows the time that is left', async () => {
    await open(allQuick());
    expect(clean(key('Dormir 1 h'))).toBe('1 h');
    key('Dormir 1 h').click();
    await tick();
    const two = [...el.querySelectorAll<HTMLButtonElement>('dialog .ui-row')].find(
      (row) => clean(row) === '2 h',
    )!;
    two.click();
    await tick();
    expect(state('Estudo').request.body).toEqual({ set: { sleep: 120 } });
    key('Timer para desligar').click();
    await tick();
    expect(el.querySelector('app-power-window dialog')!.getAttribute('aria-label')).toBe(
      'Desligar o ar?',
    );
  });

  it('shows the time of the shutdown in the shortest way', async () => {
    await open(heats());
    expect(clean(key('Timer para desligar 1h30'))).toBe('1h30');
    await tick(25 * 60_000);
    expect(clean(key('Timer para desligar 1h05'))).toBe('1h05');
  });

  it('says the room, the humidity and the filter in one line, only what the unit tells', async () => {
    await open(allQuick());
    expect(clean(el.querySelector('.strip .room'))).toBe('Ambiente 25° · Umidade 48% · Filtro 67%');
    fixture.destroy();
    await open(makeUnit('Sala', { state: { current: null } }));
    expect(el.querySelector('.strip .room')).toBeNull();
    fixture.destroy();
    // The ring already shows the air of the room.
    await open(heats());
    expect(el.querySelector('.strip .room')).toBeNull();
  });

  it('a function of an unknown kind has no quick key', async () => {
    const control = { place: 'comfort', label: 'x', value: 2, kind: 'range' } as const;
    await open(withControl(cools(), { ...control, id: 'energySaving', min: 0, max: 3 }));
    expect(el.querySelector('app-climate-quick')).toBeNull();
  });
});
