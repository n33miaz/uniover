import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { ClimateAvailability } from '../../core/modules/climate-availability';
import { SessionState } from '../../core/session/session-state';
import { TARGET_DELAY_MS } from './climate-store';
import { NO_LIMITS, makeUnit } from './climate-test-kit';
import { ClimatePage } from './climate.page';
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

  it('shows one card per unit, with the mode, the degrees and the time it turns off', async () => {
    await open([
      makeUnit('Sala', { state: { offInMinutes: 30 } }),
      makeUnit('Quarto', { state: { power: false, target: 21 } }),
      makeUnit('Varanda', { online: false }),
    ]);
    expect(all('app-climate-cards button')).toEqual([
      'Sala Frio desliga às 22:30 23°',
      'Quarto Desligado 21°',
      'Varanda Sem conexão',
    ]);
    expect(el.querySelectorAll('.dot')).toHaveLength(3);
    expect(text('.left')).toBe('Desliga em 30 min');
    expect(TestBed.inject(ClimateAvailability).available()).toBe(true);
  });

  it('has no dots for a single unit', async () => {
    await open([makeUnit('Sala')]);
    expect(el.querySelectorAll('.dot')).toHaveLength(0);
  });

  it('blends the color, the arc and the number while the cards slide', async () => {
    await open([
      makeUnit('Sala', { state: { target: 20 } }),
      makeUnit('Quarto', { state: { target: 26, mode: 'heat' } }),
    ]);
    const screen = el.querySelector<HTMLElement>('.climate')!;
    const arc = () => el.querySelector('.arc')!.getAttribute('stroke-dasharray');
    expect(screen.style.getPropertyValue('--tone')).toBe('var(--climate-cool)');
    const before = arc();

    const row = el.querySelector<HTMLElement>('.cards')!;
    const cards = el.querySelectorAll<HTMLElement>('.cards button');
    Object.defineProperty(cards[0], 'offsetLeft', { value: 0 });
    Object.defineProperty(cards[1], 'offsetLeft', { value: 200 });
    row.scrollLeft = 80;
    row.dispatchEvent(new Event('scroll'));
    fixture.detectChanges();
    expect(text('.number')).toBe('22°');
    expect(screen.style.getPropertyValue('--tone')).toBe(
      'color-mix(in srgb, var(--climate-heat) 40%, var(--climate-cool))',
    );
    expect(arc()).not.toBe(before);
    expect(cards[0].getAttribute('aria-current')).toBe('true');

    row.scrollLeft = 200;
    row.dispatchEvent(new Event('scroll'));
    fixture.detectChanges();
    expect(text('.number')).toBe('26°');
    expect(cards[1].getAttribute('aria-current')).toBe('true');
    expect(el.querySelectorAll('.dot')[1].classList.contains('on')).toBe(true);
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
    expect(text('[role=status]')).toBe('Enviando');
    await tick(TARGET_DELAY_MS);
    const request = http.expectOne(`${UNITS}/Sala/state`);
    expect(request.request.body).toEqual({ target: 25 });
    expect(text('[role=status]')).toBe('Enviando');
    request.flush(makeUnit('Sala', { state: { target: 25 } }));
    await tick();
    expect(text('[role=status]')).toBe('Confirmado pelo ar');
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
    expect(text('[role=alert]')).toBe('A marca do ar não respondeu. Tente de novo.');
    expect(text('[role=status]')).toBe('');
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
    expect(text('dialog h2')).toBe('Desligar o ar?');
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
    expect(text('.empty p')).toBe(
      'Nenhum ar encontrado nessa conta. Só aparece o ar que tem Wi-Fi e já está no aplicativo da marca.',
    );
    button('Usar Outro Token')!.click();
    await tick();
    expect(el.querySelector('#climate-token')).not.toBeNull();
  });

  it('explains a unit without connection and reads it again on request', async () => {
    await open([makeUnit('Sala', { online: false })]);
    expect(el.querySelector('app-climate-dial')).toBeNull();
    expect(text('.offline')).toContain('Este ar está sem conexão.');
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
