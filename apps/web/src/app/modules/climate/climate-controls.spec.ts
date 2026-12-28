import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SessionState } from '../../core/session/session-state';
import { TARGET_DELAY_MS } from './climate-store';
import { cools, fourWays, heats, makeUnit, withControl } from './climate-test-kit';
import { ClimatePage } from './climate.page';
import type { ClimateUnit } from './climate-types';

const UNITS = '/api/v1/climate/units';

/** The page with what each unit says that it has. */
describe('ClimatePage controls', () => {
  let http: HttpTestingController;
  let fixture: ReturnType<typeof TestBed.createComponent<ClimatePage>>;
  let el: HTMLElement;

  const tick = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
  };
  const clean = (node: Element | null | undefined) =>
    node?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
  const all = (selector: string) => [...el.querySelectorAll(selector)].map(clean);
  const button = (name: string) =>
    [...el.querySelectorAll('button')].find(
      (node) => (node.getAttribute('aria-label') ?? clean(node)) === name,
    );
  const row = (name: string) =>
    [...el.querySelectorAll<HTMLElement>('app-climate-controls .ui-row')].find((node) =>
      clean(node)!.startsWith(name),
    );
  const toggle = (name: string) => row(name)!.querySelector<HTMLInputElement>('[role=switch]')!;
  const state = (unit: string) => http.expectOne(`${UNITS}/${unit}/state`);

  async function open(...units: readonly ClimateUnit[]) {
    fixture = TestBed.createComponent(ClimatePage);
    el = fixture.nativeElement;
    fixture.detectChanges();
    http.expectOne(UNITS).flush({ connection: 'ok', units });
    await tick();
  }
  async function more() {
    button('Mais opções')!.click();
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
    http.verify();
    vi.useRealTimers();
    localStorage.clear();
  });

  it('keeps a unit that only cools as it was, with every wind it has', async () => {
    await open(cools());
    expect(all('.modes button')).toEqual(['Frio', 'Seco', 'Vento']);
    expect(all('.winds button')).toEqual(['Auto', 'Leve', '1', '2', '3']);
    expect(el.querySelector('app-climate-controls')).toBeNull();
    await more();
    expect(all('dialog .ui-row')).toEqual(['Compartilhar']);
    button('Fechar')!.click();
    await tick();
    button('Vento Leve')!.click();
    await tick();
    expect(button('Vento Leve')!.getAttribute('aria-pressed')).toBe('true');
    expect(state('Sala').request.body).toEqual({ set: { fan: 'breeze' } });
  });

  it('says in the ring why there are no degrees, and draws the way of the air below', async () => {
    await open(heats());
    expect(clean(el.querySelector('.ring'))).toContain('Só no Frio e no Quente');
    expect(all('.air .ui-row')).toEqual(['Sobe e Desce']);
    toggle('Sobe e Desce').click();
    await tick();
    expect(toggle('Sobe e Desce').checked).toBe(true);
    expect(clean(el.querySelector('.strip [role=status]'))).toBe('Enviando');
    expect(state('Quarto').request.body).toEqual({ set: { swingVertical: true } });
  });

  it('sends the changes the page already had by the id of the control too', async () => {
    await open(cools());
    button('Mais um grau')!.click();
    await tick(TARGET_DELAY_MS);
    const request = state('Sala');
    expect(request.request.body).toEqual({ set: { target: 20 } });
    request.flush(cools());
    await tick();
    button('Seco')!.click();
    await tick();
    expect(state('Sala').request.body).toEqual({ set: { mode: 'dry' } });
  });

  it('puts the rest in one sheet, in its own words', async () => {
    await open(fourWays(true));
    expect(all('.air .ui-row')).toEqual(['Vento em Volta']);
    await more();
    expect(clean(el.querySelector('dialog h2'))).toBe('Mais');
    expect(all('dialog .ui-row')).toEqual([
      'Econômico',
      'Desligar em Sem hora',
      'Filtro 67%',
      'Defeito Nenhum',
      'Compartilhar',
    ]);
    expect(toggle('Econômico').checked).toBe(true);
    toggle('Econômico').click();
    await tick();
    expect(state('Loja').request.body).toEqual({ set: { energySaving: false } });
  });

  it('puts a refused control back and says why by it, once', async () => {
    await open(fourWays(true));
    await more();
    toggle('Econômico').click();
    await tick();
    expect(toggle('Econômico').checked).toBe(false);
    state('Loja').flush(
      { type: 'https://uniover.app/problems/climate-not-supported' },
      { status: 422, statusText: 'x' },
    );
    await tick(60_000);
    expect(toggle('Econômico').checked).toBe(true);
    expect(clean(row('Econômico')!.querySelector('[role=alert]'))).toBe(
      'Este ar não aceita esse ajuste.',
    );
    expect(row('Filtro')!.querySelector('[role=alert]')).toBeNull();
  });

  it('turns a blocked control off with its reason', async () => {
    await open(fourWays(false));
    expect(clean(row('Vento em Volta'))).toBe('Vento em Volta Ligue o ar');
    expect(toggle('Vento em Volta').disabled).toBe(true);
    await more();
    expect(toggle('Econômico').disabled).toBe(true);
    expect((row('Desligar em') as HTMLButtonElement).disabled).toBe(true);
    expect(clean(row('Desligar em'))).toContain('Ligue o ar');
    expect(clean(row('Filtro'))).toBe('Filtro 67%');
  });

  it('opens the present sheet to choose when to turn off', async () => {
    await open(heats());
    await more();
    expect(clean(row('Desligar em'))).toBe('Desligar em 1 h 30 min');
    row('Desligar em')!.click();
    await tick();
    expect(el.querySelector('app-power-window dialog')!.getAttribute('aria-label')).toBe(
      'Desligar o ar?',
    );
  });

  it('chooses the hours of another timer, inside its limit, and clears it', async () => {
    const timer = { kind: 'timer', place: 'time', label: 'x', max: 420 } as const;
    await open(withControl(cools(), { ...timer, id: 'sleep', value: 60 }));
    await more();
    expect(clean(row('Dormir'))).toBe('Dormir 1 h');
    row('Dormir')!.click();
    await tick();
    expect(all('app-climate-options-sheet .ui-row')).toEqual([
      'Sem hora',
      '1 h',
      '2 h',
      '4 h',
      '6 h',
    ]);
    button('2 h')!.click();
    await tick();
    expect(el.querySelector('app-climate-options-sheet')).toBeNull();
    const request = state('Sala');
    expect(request.request.body).toEqual({ set: { sleep: 120 } });
    request.flush(withControl(cools(), { ...timer, id: 'sleep', value: 120 }));
    await tick();
    row('Dormir')!.click();
    await tick();
    button('Sem hora')!.click();
    await tick();
    expect(state('Sala').request.body).toEqual({ set: { sleep: null } });
  });

  it('draws an unknown control by its place and kind, and ignores an unknown kind', async () => {
    let unit = withControl(cools(), {
      id: 'x1',
      kind: 'range',
      place: 'air',
      label: 'Força',
      value: 2,
      min: 1,
      max: 7,
      step: 1,
    });
    unit = withControl(unit, {
      id: 'x2',
      kind: 'choice',
      place: 'main',
      label: 'Aba',
      value: 'a',
      options: [
        { id: 'a', label: 'Alta' },
        { id: 'b', label: 'Baixa' },
      ],
    });
    unit = withControl(unit, {
      id: 'x3',
      kind: 'hologram',
      place: 'air',
      label: 'Outro',
      value: 1,
    });
    unit = withControl(unit, {
      id: 'x4',
      kind: 'switch',
      place: 'garden',
      label: 'Jardim',
      value: null,
    });
    await open(unit);
    expect(all('.air .ui-row-title')).toEqual(['Força', 'Aba']);
    expect(el.textContent).not.toContain('Outro');

    // Quick touches rest and leave as one request, inside the limits.
    for (let press = 0; press < 9; press++) button('Mais Força')!.click();
    await tick();
    expect(clean(row('Força')!.querySelector('output'))).toBe('7');
    expect(button('Mais Força')!.disabled).toBe(true);
    await tick(TARGET_DELAY_MS);
    const request = state('Sala');
    expect(request.request.body).toEqual({ set: { x1: 7 } });
    request.flush(unit);
    await tick();
    button('Aba Baixa')!.click();
    await tick();
    expect(state('Sala').request.body).toEqual({ set: { x2: 'b' } });

    await more();
    expect(all('dialog .ui-row')).toEqual(['Jardim', 'Compartilhar']);
  });

  it('opens a sheet for a choice too long for one line, and for more winds than fit', async () => {
    const winds = ['auto', 'breeze', 'slow', 'low', 'medium', 'high', 'power'];
    const long = withControl(
      {
        ...cools(),
        controls: cools().controls!.map((control) =>
          control.id === 'fan'
            ? { ...control, options: winds.map((id, at) => ({ id, label: String(at) })) }
            : control,
        ),
      },
      {
        id: 'x',
        kind: 'choice',
        place: 'comfort',
        label: 'Perfil',
        value: 'a',
        options: [
          { id: 'a', label: 'Bem devagar' },
          { id: 'b', label: 'Muito rápido' },
          { id: 'c', label: 'Equilibrado' },
        ],
      },
    );
    await open(long);
    expect(el.querySelector('.winds')).toBeNull();
    button('Vento Auto')!.click();
    await tick();
    expect(all('app-climate-options-sheet .ui-row')).toHaveLength(7);
    el.querySelectorAll<HTMLElement>('app-climate-options-sheet .ui-row')[6].click();
    await tick();
    const request = state('Sala');
    expect(request.request.body).toEqual({ set: { fan: 'power' } });
    request.flush(long);
    await tick();

    await more();
    expect(clean(row('Perfil'))).toBe('Perfil Bem devagar');
    row('Perfil')!.click();
    await tick();
    const rows = [...el.querySelectorAll('app-climate-options-sheet .ui-row')];
    expect(rows.map((node) => node.getAttribute('aria-current'))).toEqual(['true', null, null]);
    button('Muito rápido')!.click();
    await tick();
    expect(state('Sala').request.body).toEqual({ set: { x: 'b' } });
    expect(clean(row('Perfil'))).toBe('Perfil Muito rápido');
  });

  it('has nothing new without controls in the answer', async () => {
    await open(makeUnit('Sala'));
    expect(all('.winds button')).toEqual(['Auto', '1', '2', '3']);
    expect(el.querySelector('app-climate-controls')).toBeNull();
    await more();
    expect(all('dialog .ui-row')).toEqual(['Compartilhar']);
    button('Fechar')!.click();
    await tick();
    button('Vento 1')!.click();
    await tick();
    expect(state('Sala').request.body).toEqual({ fan: 'low' });
  });
});

describe('ClimatePage turning everything off', () => {
  let http: HttpTestingController;
  let fixture: ReturnType<typeof TestBed.createComponent<ClimatePage>>;
  let el: HTMLElement;

  const tick = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
  };
  const clean = (node: Element | null) => node?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
  const everything = () => el.querySelector<HTMLButtonElement>('button.all');
  const off = { power: false };

  async function open(...units: readonly ClimateUnit[]) {
    fixture = TestBed.createComponent(ClimatePage);
    el = fixture.nativeElement;
    fixture.detectChanges();
    http.expectOne(UNITS).flush({ connection: 'ok', units });
    await tick();
    el.querySelector<HTMLButtonElement>('.head .power')!.click();
    await tick();
  }

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => {
    fixture.destroy();
    http.verify();
    vi.useRealTimers();
  });

  it('is offered only with two units on or more', async () => {
    await open(
      makeUnit('Sala'),
      makeUnit('Quarto', { state: off }),
      makeUnit('Varanda', { online: false }),
    );
    expect(everything()).toBeNull();
    fixture.destroy();
    await open(makeUnit('Sala'), makeUnit('Quarto'), makeUnit('Varanda', { state: off }));
    expect([...everything()!.querySelectorAll('.opt-text > span')].map(clean)).toEqual([
      'Desligar Tudo',
      'Sala e Quarto',
    ]);
  });

  it('asks once, and then names the units that did not turn off', async () => {
    const units = ['Sala', 'Quarto', 'Loja', 'Varanda'].map((id) => makeUnit(id));
    await open(...units, makeUnit('Sótão', { online: false }));
    everything()!.click();
    everything()!.click();
    await tick();
    const request = http.expectOne(`${UNITS}/off`);
    expect(request.request.method).toBe('POST');
    const results = ['off', 'failed', 'offline', 'already', 'offline'];
    request.flush({
      units: [...units.map(({ id }) => id), 'Sótão'].map((id, at) => ({ id, result: results[at] })),
    });
    await tick();
    http.expectOne(UNITS).flush({
      connection: 'ok',
      units: [
        makeUnit('Sala', { state: off }),
        makeUnit('Quarto'),
        makeUnit('Loja', { online: false }),
        makeUnit('Varanda', { state: off }),
        makeUnit('Sótão', { online: false }),
      ],
    });
    await tick();
    expect(el.querySelector('dialog')).toBeNull();
    expect(clean(el.querySelector('.strip [role=alert]'))).toBe('Não desligaram: Quarto e Loja.');
    expect(clean(el.querySelector('.mode'))).toBe('Desligado');
  });

  it('drops the degrees that waited, and says nothing when all of them are off', async () => {
    await open(makeUnit('Sala'), makeUnit('Quarto'));
    el.querySelector<HTMLButtonElement>('.plus')!.click();
    everything()!.click();
    await tick();
    http.expectOne(`${UNITS}/off`).flush({
      units: [
        { id: 'Sala', result: 'off' },
        { id: 'Quarto', result: 'off' },
      ],
    });
    await tick();
    // Even when the reading fails the screen knows what was turned off.
    http.expectOne(UNITS).flush(null, { status: 502, statusText: 'x' });
    await tick(TARGET_DELAY_MS * 2);
    expect(clean(el.querySelector('.mode'))).toBe('Desligado');
    expect(clean(el.querySelector('.number'))).toBe('23°');
  });

  it('keeps the sheet open with the reason when the request fails', async () => {
    await open(makeUnit('Sala'), makeUnit('Quarto'));
    everything()!.click();
    await tick();
    http.expectOne(`${UNITS}/off`).flush(null, { status: 403, statusText: 'x' });
    await tick();
    expect(clean(el.querySelector('dialog [role=alert]'))).toBeTruthy();
    expect(clean(el.querySelector('.mode'))).toBe('Frio');
  });
});
