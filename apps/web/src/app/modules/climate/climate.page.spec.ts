import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { ClimateAvailability } from '../../core/modules/climate-availability';
import { SessionState } from '../../core/session/session-state';
import { TARGET_DELAY_MS } from './climate-store';
import { NO_LIMITS, makeUnit } from './climate-test-kit';
import { ClimatePage } from './climate.page';
import { CLIMATE_ROUTES } from './climate.routes';
import type { ClimateUnit } from './climate-types';

const UNITS = '/api/v1/climate/units';
const NOW = new Date(2026, 9, 18, 22, 0);

describe('ClimatePage', () => {
  let http: HttpTestingController;
  let fixture: ReturnType<typeof TestBed.createComponent<ClimatePage>>;
  let el: HTMLElement;

  const tick = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
  };
  const text = (selector: string) =>
    el.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
  const all = (selector: string) =>
    [...el.querySelectorAll(selector)].map((node) => node.textContent?.replace(/\s+/g, ' ').trim());
  const button = (name: string) =>
    [...el.querySelectorAll('button')].find(
      (node) => (node.getAttribute('aria-label') ?? node.textContent?.trim()) === name,
    );

  async function open(units: readonly ClimateUnit[], connection = 'ok') {
    fixture = TestBed.createComponent(ClimatePage);
    el = fixture.nativeElement;
    fixture.detectChanges();
    http.expectOne(UNITS).flush({ connection, units });
    await tick();
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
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

  it('draws its own header: back, the name of the unit, the state and the power button', async () => {
    await open([makeUnit('Sala')]);
    const back = el.querySelector<HTMLAnchorElement>('.head .lead a')!;
    expect([back.getAttribute('href'), back.getAttribute('aria-label')]).toEqual([
      '/',
      'Voltar ao Início',
    ]);
    expect(text('h1')).toBe('Sala');
    expect(el.querySelector('h1 button')).toBeNull();
    expect(text('.head .status')).toBe('Frio');
    expect(button('Desligar Sala')!.closest('.head .actions')).not.toBeNull();
    expect(el.querySelector('.scheduled')).toBeNull();
    expect(TestBed.inject(ClimateAvailability).available()).toBe(true);
  });

  it('leaves the title to the page, so the bar of the shell stays away', () => {
    expect(CLIMATE_ROUTES[0].data).toEqual({ title: '' });
  });

  it.each([
    [{ power: true }, true, 'green'],
    [{ power: false }, true, 'green'],
    [{ power: true }, false, 'red'],
  ])('paints the state of the unit, %o online %s, %s', async (state, online, color) => {
    await open([makeUnit('Sala', { state, online })]);
    expect(el.querySelector('.head .dot')!.getAttribute('data-color')).toBe(color);
  });

  it('marks the power button and says how long is left when a time to turn off is set', async () => {
    await open([makeUnit('Sala', { state: { offInMinutes: 30 } })]);
    expect(el.querySelector('.power .scheduled')).not.toBeNull();
    expect(text('.left')).toBe('Desliga em 30 min');
  });

  it('switches the unit in the sheet that the name opens', async () => {
    await open([
      makeUnit('Sala', { state: { offInMinutes: 30 } }),
      makeUnit('Quarto', { state: { power: false, target: 21 }, can: { modes: ['cool', 'dry'] } }),
      makeUnit('Varanda', { online: false }),
    ]);
    button('Sala, trocar de ar')!.click();
    await tick();
    expect(text('dialog h2')).toBe('Escolher o ar');
    expect(all('dialog .ui-row')).toEqual([
      'Sala Frio · desliga às 22:30 23°',
      'Quarto Desligado 21°',
      'Varanda Sem conexão',
    ]);
    const rows = el.querySelectorAll<HTMLElement>('dialog .ui-row');
    expect([...rows].map((row) => row.getAttribute('aria-current'))).toEqual(['true', null, null]);

    rows[1].click();
    await tick();
    expect(el.querySelector('dialog')).toBeNull();
    expect(text('h1')).toBe('Quarto');
    expect(text('.number')).toBe('21°');
    expect(all('.modes button')).toEqual(['Frio', 'Seco']);
    expect(button('Ligar Quarto')).toBeDefined();
  });

  it('closes the sheet of the units without a choice', async () => {
    await open([makeUnit('Sala'), makeUnit('Quarto')]);
    button('Sala, trocar de ar')!.click();
    await tick();
    button('Fechar')!.click();
    await tick();
    expect(el.querySelector('dialog')).toBeNull();
    expect(text('h1')).toBe('Sala');
  });

  it('goes to the first unit when the chosen one is gone', async () => {
    await open([makeUnit('Sala'), makeUnit('Quarto')]);
    button('Sala, trocar de ar')!.click();
    await tick();
    el.querySelectorAll<HTMLElement>('dialog .ui-row')[1].click();
    await tick();
    document.dispatchEvent(new Event('visibilitychange'));
    http.expectOne(UNITS).flush({ connection: 'ok', units: [makeUnit('Sala')] });
    await tick();
    expect(text('h1')).toBe('Sala');
  });

  it('repeats the degrees while a key is held, and sends only the last one', async () => {
    await open([makeUnit('Sala')]);
    const more = button('Mais um grau')!;
    more.dispatchEvent(new MouseEvent('pointerdown', { button: 0, bubbles: true }));
    await tick(400);
    expect(text('.number')).toBe('24°');
    await tick(500);
    expect(text('.number')).toBe('26°');
    more.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
    // The click of the browser at the end of the hold is not one more touch.
    more.dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true }));
    await tick(TARGET_DELAY_MS);
    expect(http.expectOne(`${UNITS}/Sala/state`).request.body).toEqual({ target: 26 });
  });

  it('changes the wind with a touch and with a drag of the switch', async () => {
    await open([makeUnit('Sala', { can: { fan: ['low', 'high'] }, state: { fan: 'low' } })]);
    expect(button('Vento 1')!.getAttribute('aria-pressed')).toBe('true');
    button('Vento 3')!.click();
    await tick();
    const request = http.expectOne(`${UNITS}/Sala/state`);
    expect(request.request.body).toEqual({ fan: 'high' });
    request.flush(makeUnit('Sala', { can: { fan: ['low', 'high'] }, state: { fan: 'high' } }));
    await tick();
    expect(el.querySelector<HTMLElement>('.winds')!.style.getPropertyValue('--slide-index')).toBe(
      '1',
    );
  });

  it('shows only the modes and winds the unit has, in the order of the design', async () => {
    await open([makeUnit('Sala')]);
    expect(all('.modes button')).toEqual(['Frio', 'Quente', 'Seco', 'Vento', 'Auto']);
    expect(all('.winds button')).toEqual(['Auto', '1', '2', '3']);
    fixture.destroy();
    await open([makeUnit('Sala', { can: { modes: ['dry', 'cool'], fan: [], offTimer: false } })]);
    expect(all('.modes button')).toEqual(['Frio', 'Seco']);
    expect(el.querySelector('.winds')).toBeNull();
    button('Desligar Sala')!.click();
    await tick();
    expect(el.querySelector('app-power-schedule')).toBeNull();
  });

  it('changes the degrees with the two buttons and confirms after the answer', async () => {
    await open([makeUnit('Sala')]);
    button('Mais um grau')!.click();
    button('Mais um grau')!.click();
    button('Mais um grau')!.click();
    button('Menos um grau')!.click();
    await tick();
    expect(text('.number')).toBe('25°');
    expect(text('.strip [role=status]')).toBe('Enviando');
    await tick(TARGET_DELAY_MS);
    const request = http.expectOne(`${UNITS}/Sala/state`);
    expect(request.request.body).toEqual({ target: 25 });
    expect(text('.strip [role=status]')).toBe('Enviando');
    request.flush(makeUnit('Sala', { state: { target: 25 } }));
    await tick();
    expect(text('.strip [role=status]')).toBe('Confirmado pelo ar');
  });

  it('counts every quick press of the arrow keys, up to the limit of the unit', async () => {
    await open([makeUnit('Sala', { state: { target: 28 } })]);
    const slider = el.querySelector('[role=slider]')!;
    for (let press = 0; press < 4; press++)
      slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }));
    await tick(TARGET_DELAY_MS);
    http.expectOne(`${UNITS}/Sala/state`).flush(makeUnit('Sala', { state: { target: 30 } }));
    await tick();
    slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }));
    await tick(TARGET_DELAY_MS);
    expect(text('.number')).toBe('30°');
  });

  it.each(['dry', 'fan'] as const)(
    'shows the degrees without any way to change them in a mode without limits, %s',
    async (mode) => {
      await open([makeUnit('Sala', { state: { mode, target: 24.5 }, can: NO_LIMITS })]);
      expect(text('.number')).toBe('24,5°');
      expect(el.querySelector('[role=slider]')).toBeNull();
      expect(button('Menos um grau')).toBeUndefined();
      expect(button('Mais um grau')).toBeUndefined();
      expect(button('Desligar Sala')).toBeDefined();
      expect(all('.modes button')).toHaveLength(5);
      fixture.destroy();
      await open([makeUnit('Sala', { state: { mode, target: null }, can: NO_LIMITS })]);
      expect(text('.number')).toBe('27°');
      fixture.destroy();
      await open([
        makeUnit('Sala', { state: { mode, target: null, current: null }, can: NO_LIMITS }),
      ]);
      expect(text('.number')).toBe('--');
    },
  );

  it('brings the dial back when a mode has limits again', async () => {
    await open([makeUnit('Sala', { state: { mode: 'dry', target: null }, can: NO_LIMITS })]);
    expect(el.querySelector('[role=slider]')).toBeNull();
    button('Frio')!.click();
    await tick();
    expect(el.querySelector('[role=slider]')).toBeNull();
    http.expectOne(`${UNITS}/Sala/state`).flush(makeUnit('Sala', { can: { min: 18 } }));
    await tick();
    expect(el.querySelector('[role=slider]')!.getAttribute('aria-valuemin')).toBe('18');
    expect(el.querySelector('.knob')).not.toBeNull();
    button('Mais um grau')!.click();
    await tick(TARGET_DELAY_MS);
    expect(http.expectOne(`${UNITS}/Sala/state`).request.body).toEqual({ target: 24 });
  });

  it('puts the screen back when the command fails and says why', async () => {
    await open([makeUnit('Sala')]);
    button('Seco')!.click();
    await tick();
    expect(button('Seco')!.getAttribute('aria-pressed')).toBe('true');
    http
      .expectOne(`${UNITS}/Sala/state`)
      .flush(
        { type: 'https://uniover.app/problems/climate-maker-failed' },
        { status: 502, statusText: 'x' },
      );
    await tick();
    expect(button('Frio')!.getAttribute('aria-pressed')).toBe('true');
    expect(text('.strip [role=alert]')).toBe('A marca do ar não respondeu. Tente de novo.');
    expect(text('.strip [role=status]')).toBe('');
  });

  it('turns on at once when it is off', async () => {
    await open([makeUnit('Sala', { state: { power: false } })]);
    expect(button('Mais um grau')!.disabled).toBe(true);
    button('Ligar Sala')!.click();
    await tick();
    expect(el.querySelector('dialog')).toBeNull();
    const request = http.expectOne(`${UNITS}/Sala/state`);
    expect(request.request.body).toEqual({ power: true });
    request.flush(makeUnit('Sala'));
    await tick();
    expect(button('Desligar Sala')).toBeDefined();
  });

  it('asks before turning off, with the schedule in the same sheet', async () => {
    await open([makeUnit('Sala')]);
    button('Desligar Sala')!.click();
    await tick();
    expect(el.querySelector('dialog')!.getAttribute('aria-label')).toBe('Desligar o ar?');
    http.expectNone(`${UNITS}/Sala/state`);
    expect(button('Cancelar agendamento')).toBeUndefined();

    button('30 min')!.click();
    await tick();
    el.querySelector<HTMLButtonElement>('.schedule-confirm')!.click();
    const put = http.expectOne(`${UNITS}/Sala/off-timer`);
    expect(put.request.body).toEqual({ minutes: 30 });
    put.flush(makeUnit('Sala', { state: { offInMinutes: 30 } }));
    await tick();
    expect(text('.schedule-active')).toContain('Desliga às 22:30');

    button('Cancelar agendamento')!.click();
    const drop = http.expectOne(`${UNITS}/Sala/off-timer`);
    expect(drop.request.method).toBe('DELETE');
    drop.flush(makeUnit('Sala'));
    await tick();
    expect(button('Cancelar agendamento')).toBeUndefined();

    button('Desligar')!.click();
    const off = http.expectOne(`${UNITS}/Sala/state`);
    expect(off.request.body).toEqual({ power: false });
    off.flush(makeUnit('Sala', { state: { power: false } }));
    await tick();
    expect(el.querySelector('dialog')).toBeNull();
    expect(text('.mode')).toBe('Desligado');
  });

  it('keeps the sheet open with the reason when turning off fails', async () => {
    await open([makeUnit('Sala')]);
    button('Desligar Sala')!.click();
    await tick();
    button('Desligar')!.click();
    http
      .expectOne(`${UNITS}/Sala/state`)
      .flush(null, { status: 429, statusText: 'x', headers: { 'Retry-After': '90' } });
    await tick();
    expect(text('dialog [role=alert]')).toBe(
      'Muitos pedidos seguidos. Tente de novo em 2 minutos.',
    );
  });

  it('teaches how to connect and never keeps the token', async () => {
    await open([], 'none');
    expect(el.querySelectorAll('ol li')).toHaveLength(3);
    const link = el.querySelector<HTMLAnchorElement>('ol a')!;
    expect(link.href).toBe('https://connect-pat.lgthinq.com/');
    expect(link.rel).toContain('noopener');
    const token = el.querySelector<HTMLInputElement>('#climate-token')!;
    const country = el.querySelector<HTMLInputElement>('#climate-country')!;
    expect([token.type, token.autocomplete, country.value]).toEqual(['password', 'off', 'BR']);

    token.value = ' synthetic-token ';
    token.dispatchEvent(new Event('input'));
    country.value = 'pt';
    country.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    button('Conectar')!.click();
    const put = http.expectOne('/api/v1/climate/connection');
    expect(put.request.body).toEqual({ token: 'synthetic-token', country: 'PT' });
    put.flush(null, { status: 204, statusText: 'x' });
    await tick();
    http.expectOne(UNITS).flush({ connection: 'ok', units: [makeUnit('Sala')] });
    await tick();
    expect(el.querySelector('#climate-token')).toBeNull();
    expect(text('.number')).toBe('23°');
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain('synthetic-token');
  });

  it('says when the token is refused, on connecting and later', async () => {
    await open([], 'refused');
    expect(text('[role=alert]')).toBe('A marca não aceita mais o token guardado. Crie outro.');
    const token = el.querySelector<HTMLInputElement>('#climate-token')!;
    token.value = 'synthetic-token';
    token.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    button('Conectar')!.click();
    http
      .expectOne('/api/v1/climate/connection')
      .flush(
        { type: 'https://uniover.app/problems/climate-token-refused' },
        { status: 422, statusText: 'x' },
      );
    await tick();
    expect(text('[role=alert]')).toBe(
      'A marca recusou este token. Confira se copiou tudo ou crie outro.',
    );
  });

  it('explains an account without any unit', async () => {
    await open([]);
    expect(text('.empty h2')).toBe('Nenhum Ar Encontrado');
    expect(text('.empty p')).toBe(
      'Só aparece o ar que tem Wi-Fi e já está no aplicativo da marca.',
    );
    expect(el.querySelectorAll('.empty .primary')).toHaveLength(1);
    expect(text('h1')).toBe('Ar');
    expect(el.querySelector('.head .power')).toBeNull();
    button('Usar Outro Token')!.click();
    await tick();
    expect(el.querySelector('#climate-token')).not.toBeNull();
  });

  it('explains a unit without connection and reads it again on request', async () => {
    await open([makeUnit('Sala', { online: false })]);
    expect(el.querySelector('app-climate-dial')).toBeNull();
    expect(text('.empty h2')).toBe('Ar sem Conexão');
    expect(button('Desligar Sala')!.disabled).toBe(true);
    button('Tentar de Novo')!.click();
    http.expectOne(UNITS).flush({ connection: 'ok', units: [makeUnit('Sala')] });
    await tick();
    expect(el.querySelector('app-climate-dial')).not.toBeNull();
  });

  it('says that there were too many requests, with the time to wait when the API tells it', async () => {
    await open([], 'busy');
    expect(text('[role=alert]')).toBe(
      'A marca recebeu pedidos demais. Espere alguns minutos e tente de novo.',
    );
    button('Tentar de Novo')!.click();
    http
      .expectOne(UNITS)
      .flush(null, { status: 429, statusText: 'x', headers: { 'Retry-After': '30' } });
    await tick();
    expect(text('[role=alert]')).toBe('Muitos pedidos seguidos. Tente de novo em 30 segundos.');
  });

  it('reads again only when it comes back to the front', async () => {
    await open([makeUnit('Sala')]);
    await tick(10 * 60_000);
    http.expectNone(UNITS);
    const state = vi.spyOn(document, 'visibilityState', 'get');
    state.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    http.expectNone(UNITS);
    state.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    http.expectOne(UNITS).flush({ connection: 'ok', units: [makeUnit('Sala')] });
    state.mockRestore();
  });

  it('sends the last touch when the person leaves right after it', async () => {
    await open([makeUnit('Sala')]);
    button('Mais um grau')!.click();
    fixture.destroy();
    expect(http.expectOne(`${UNITS}/Sala/state`).request.body).toEqual({ target: 24 });
  });

  describe('with the family', () => {
    const FAMILY = '/api/v1/identity/household';
    const HOLDER = '00000000-0000-4000-8000-000000000103';
    const OWN = '00000000-0000-4000-8000-000000000131';
    const families = (displayName = 'Bia') => ({
      own: null,
      others: [
        {
          members: [
            { userId: 'conta', displayName: 'Conta', isOwner: false },
            { userId: HOLDER, displayName, isOwner: true },
          ],
        },
      ],
    });
    const received = (id: string, until?: string) => makeUnit(id, { sharedBy: HOLDER, until });
    const share = () =>
      [...el.querySelectorAll('a')].find((a) => a.textContent?.trim() === 'Compartilhar');

    it.each([true, false])(
      'opens the invite of the family with the unit of the page chosen, online %s',
      async (online) => {
        await open([makeUnit('Sala'), makeUnit(OWN, { name: 'Quarto', online })]);
        button('Sala, trocar de ar')!.click();
        await tick();
        el.querySelectorAll<HTMLElement>('dialog .ui-row')[1].click();
        await tick();
        button('Mais opções')!.click();
        await tick();
        expect(share()!.getAttribute('href')).toBe(
          `/familia/convidar?modulo=module:climate&coisa=${OWN}`,
        );
        http.expectNone(FAMILY);
      },
    );

    it('says whose a received unit is and until when, and does not let it be given', async () => {
      await open([received('Sala', new Date(2026, 9, 19).toISOString())]);
      http.expectOne(FAMILY).flush(families());
      await tick();
      expect(text('.strip app-received-from')).toBe('De Bia Até hoje, 23h59');
      expect(button('Mais opções')).toBeUndefined();
      expect(share()).toBeUndefined();
    });

    it('says only whose it is when the access has no end', async () => {
      await open([received('Sala')]);
      http.expectOne(FAMILY).flush(families());
      await tick();
      expect(text('.strip app-received-from')).toBe('De Bia');
    });

    it('names the owner in the sheet of the units, only under the received ones', async () => {
      await open([
        makeUnit('Sala'),
        received('Quarto', new Date(2026, 9, 19, 18).toISOString()),
        received('Varanda'),
      ]);
      http.expectOne(FAMILY).flush(families());
      await tick();
      expect(text('.strip app-received-from')).toBe('');
      button('Sala, trocar de ar')!.click();
      await tick();
      expect(all('dialog .ui-row app-received-from')).toEqual(['De Bia Até amanhã, 18h', 'De Bia']);
    });

    it('a family that cannot be read stops nothing, and is read again with the units', async () => {
      await open([received('Sala')]);
      http.expectOne(FAMILY).flush(null, { status: 503, statusText: 'x' });
      await tick();
      expect(text('.strip app-received-from')).toBe('');
      expect(el.querySelector('.strip [role=alert]')).toBeNull();
      expect(button('Desligar Sala')).toBeDefined();
      document.dispatchEvent(new Event('visibilitychange'));
      http.expectOne(UNITS).flush({ connection: 'ok', units: [received('Sala')] });
      await tick();
      http.expectOne(FAMILY).flush(families());
      await tick();
      expect(text('.strip app-received-from')).toBe('De Bia');
    });
  });

  it('goes back to the home when the module is off', async () => {
    const go = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    fixture = TestBed.createComponent(ClimatePage);
    el = fixture.nativeElement;
    fixture.detectChanges();
    http.expectOne(UNITS).flush(null, { status: 404, statusText: 'x' });
    await tick();
    expect(go).toHaveBeenCalledWith('/', { replaceUrl: true });
    expect(TestBed.inject(ClimateAvailability).available()).toBe(false);
  });
});
