import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SessionState } from '../../core/session/session-state';
import type { ClimateEnergyAnswer, ClimateUnitEnergy } from './climate-energy-store';
import { makeEnergy } from './climate-energy-test-kit';
import { makeUnit, withControl } from './climate-test-kit';
import { ClimatePage } from './climate.page';
import type { ClimateUnit } from './climate-types';

const UNITS = '/api/v1/climate/units';
const ENERGY = '/api/v1/climate/energy';
const PRICE = `${ENERGY}/price`;
const HOLDER = '00000000-0000-4000-8000-000000000103';

describe('the energy in the sheet "Mais"', () => {
  let http: HttpTestingController;
  let fixture: ReturnType<typeof TestBed.createComponent<ClimatePage>>;
  let el: HTMLElement;

  const tick = async () => {
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
  };
  const clean = (node: Element | null) => node?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
  const row = () => el.querySelector<HTMLButtonElement>('app-climate-energy-row button.ui-row');
  const sheet = () => el.querySelector('app-climate-energy-sheet');
  const inSheet = (selector: string) => clean(sheet()!.querySelector(selector));
  const button = (name: string) =>
    [...el.querySelectorAll('button')].find(
      (node) => (node.getAttribute('aria-label') ?? node.textContent?.trim()) === name,
    )!;
  const field = () => sheet()!.querySelector('input')!;

  async function openMore(unit: ClimateUnit) {
    fixture = TestBed.createComponent(ClimatePage);
    el = fixture.nativeElement;
    fixture.detectChanges();
    http.expectOne(UNITS).flush({ connection: 'ok', units: [unit] });
    await tick();
    http.match('/api/v1/identity/household');
    http.expectNone(ENERGY);
    button('Mais opções').click();
    await tick();
  }
  async function answer(units: ClimateUnitEnergy[], rest: Partial<ClimateEnergyAnswer> = {}) {
    http.expectOne(ENERGY).flush({ price: null, permission: null, units, ...rest });
    await tick();
  }
  async function openEnergy(
    energy: Partial<ClimateUnitEnergy> = {},
    rest: Partial<ClimateEnergyAnswer> = {},
    unit = makeUnit('Sala'),
  ) {
    await openMore(unit);
    await answer([makeEnergy('Outro', { monthWh: 99_000 }), makeEnergy('Sala', energy)], rest);
    row()!.click();
    await tick();
  }
  async function save(price: string) {
    field().value = price;
    field().dispatchEvent(new Event('input'));
    fixture.detectChanges();
    button('Salvar').click();
    await tick();
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 4, 22, 0));
    localStorage.clear();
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
    http.verify();
    vi.useRealTimers();
    localStorage.clear();
  });

  it('shows the energy of the month of the unit on the page, asked only when "Mais" opens', async () => {
    await openMore(makeUnit('Sala'));
    expect(row()).toBeNull();
    await answer([makeEnergy('Outro', { monthWh: 99_000 }), makeEnergy('Sala')]);
    expect(clean(row())).toBe('Consumo Este mês 6 kWh');
  });

  it.each([
    ['does not count its energy', [makeEnergy('Sala', { supported: false })]],
    ['did not answer yet', [makeEnergy('Sala', { supported: null, monthWh: null, days: [] })]],
    ['is not in the answer', []],
  ])('is not there for a unit that %s', async (_, units) => {
    await openMore(makeUnit('Sala'));
    await answer(units);
    expect(row()).toBeNull();
  });

  it('is not there when the reading fails, and the next opening asks again', async () => {
    await openMore(makeUnit('Sala'));
    http.expectOne(ENERGY).flush(null, { status: 503, statusText: 'x' });
    await tick();
    expect(row()).toBeNull();
    button('Fechar').click();
    await tick();
    button('Mais opções').click();
    await tick();
    await answer([makeEnergy('Sala')]);
    expect(row()).not.toBeNull();
  });

  it('tells the two months and their days, without a cost while there is no price', async () => {
    await openEnergy();
    expect(inSheet('h2')).toBe('Consumo de Sala');
    expect(inSheet('.sum')).toBe('6 kWh');
    expect(sheet()!.querySelector('.cost')).toBeNull();
    expect(inSheet('.total')).toContain('Conta os dias completos, até 03/10.');
    expect([...sheet()!.querySelectorAll('.line')].map(clean)).toEqual([
      'sáb., 03/10 4 kWh',
      'qui., 01/10 2 kWh',
    ]);
    button('Consumo Mês Anterior').click();
    await tick();
    expect(inSheet('.sum')).toBe('2,5 kWh');
    expect(sheet()!.querySelectorAll('.line')).toHaveLength(2);
  });

  it('a month without days says so and never shows a zero', async () => {
    await openEnergy({ monthWh: null, days: [] });
    expect(clean(row())).toBe('Consumo Nenhum dia contado neste mês');
    expect(inSheet('.total')).toContain('Nenhum dia contado neste período.');
    expect(inSheet('.total')).not.toContain('kWh');
  });

  it('the price gives the cost at once, called an estimate, and is sent', async () => {
    await openEnergy();
    expect(button('Salvar').disabled).toBe(true);
    await save('0,92');
    expect(inSheet('.sum')).toBe('6 kWh R$ 5,52');
    expect(inSheet('.total')).toContain('Estimativa');
    const request = http.expectOne(PRICE);
    expect([request.request.method, request.request.body]).toEqual(['PUT', { price: 0.92 }]);
    request.flush(null, { status: 204, statusText: 'x' });
    await tick();
    expect(inSheet('.sum')).toBe('6 kWh R$ 5,52');
    expect(button('Salvar').disabled).toBe(true);
  });

  it('a refused price goes back, and what was typed stays to try again', async () => {
    await openEnergy({}, { price: 1 });
    await save('2');
    http.expectOne(PRICE).flush(null, { status: 503, statusText: 'x' });
    await tick();
    expect(inSheet('.sum')).toBe('6 kWh R$ 6,00');
    expect(inSheet('[role=alert]')).toBe('Não deu certo. Tente de novo.');
    expect(field().value).toBe('2');
    expect(button('Salvar').disabled).toBe(false);
  });

  it('an empty price erases it, and an impossible one is not sent', async () => {
    await openEnergy({}, { price: 1 });
    await save('50');
    expect(inSheet('[role=alert]')).toContain('Use de 0,01 a 10');
    expect(field().getAttribute('aria-invalid')).toBe('true');
    http.expectNone(PRICE);
    await save('');
    expect(sheet()!.querySelector('[role=alert]')).toBeNull();
    const request = http.expectOne(PRICE);
    expect(request.request.body).toEqual({ price: null });
    request.flush(null, { status: 204, statusText: 'x' });
    await tick();
    expect(inSheet('.sum')).toBe('6 kWh');
  });

  it('without the permission it says what to do and leads to another token', async () => {
    await openEnergy(
      { supported: null, monthWh: null, previousMonthWh: null, days: [], readUntil: null },
      { permission: 'missing' },
    );
    expect(clean(row())).toBe('Consumo Falta a permissão');
    expect(inSheet('.ui-notice')).toContain('permissão de consumo');
    button('Usar Outro Token').click();
    await tick();
    expect(el.querySelector('dialog')).toBeNull();
    expect(el.querySelector('app-climate-connect')).not.toBeNull();
  });

  it('a received unit shows only the energy: the price and the token are of its owner', async () => {
    const unit = withControl(makeUnit('Sala', { sharedBy: HOLDER }), {
      id: 'fault',
      kind: 'info',
      place: 'info',
      label: 'Defeito',
      value: false,
    });
    await openEnergy({}, { price: 1, permission: 'missing' }, unit);
    expect(inSheet('.sum')).toBe('6 kWh');
    expect(sheet()!.querySelector('form')).toBeNull();
    expect(sheet()!.querySelector('.ui-notice')).toBeNull();
  });
});
