import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ClimateAvailability } from '../../../core/modules/climate-availability';
import { SessionState } from '../../../core/session/session-state';
import { TARGET_DELAY_MS } from '../climate-store';
import { NO_LIMITS, makeUnit } from '../climate-test-kit';
import type { ClimateUnit } from '../climate-types';
import { ClimateHomeCard } from './climate-home-card';

const UNITS = '/api/v1/climate/units';
const STATE = '/api/v1/climate/units/Sala/state';

describe('ClimateHomeCard', () => {
  let http: HttpTestingController;
  let fixture: ReturnType<typeof TestBed.createComponent<ClimateHomeCard>>;
  let el: HTMLElement;

  const tick = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
  };
  const clean = (node?: Element | null) => node?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
  const text = (selector: string) => clean(el.querySelector(selector));
  const nameOf = (node: Element) => node.getAttribute('aria-label') ?? clean(node);
  const names = () => [...el.querySelectorAll('button')].map(nameOf);
  const press = (name: string) =>
    [...el.querySelectorAll('button')].find((node) => nameOf(node) === name)!.click();
  const mount = () => {
    fixture = TestBed.createComponent(ClimateHomeCard);
    fixture.componentRef.setInput('current', true);
    el = fixture.nativeElement;
    fixture.detectChanges();
  };
  const open = async (units: readonly ClimateUnit[], connection = 'ok') => {
    mount();
    http.expectOne(UNITS).flush({ connection, units });
    await tick();
  };

  const bring = (current: boolean) => {
    fixture.componentRef.setInput('current', current);
    fixture.detectChanges();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => {
    fixture.destroy();
    http.verify();
    vi.useRealTimers();
    localStorage.clear();
  });

  it('waits without words or keys until the first reading', async () => {
    mount();
    expect(names()).toEqual([]);
    expect(el.querySelector('.ui-skeleton')).not.toBeNull();
    http.expectOne(UNITS).flush({ connection: 'ok', units: [] });
    await tick();
    expect(text('.title')).toBe('Nenhum Ar Encontrado');
  });

  it('shows the room, the degrees that were set and the keys', async () => {
    await open([makeUnit('Sala'), makeUnit('Quarto')]);
    expect(text('.name')).toBe('Sala');
    expect(text('.says')).toBe('Frio · Ambiente 27°');
    expect(text('.degrees')).toBe('23°');
    expect(names()).toEqual(['Menos um grau', 'Mais um grau', 'Desligar Sala']);
  });

  it('says nothing of a temperature the unit does not tell', async () => {
    await open([makeUnit('Sala', { state: { current: null, target: null } })]);
    expect(text('.says')).toBe('Frio');
    expect(text('.degrees')).toBe('--');
  });

  it('joins quick touches in one command, and sends the next only after its answer', async () => {
    await open([makeUnit('Sala')]);
    press('Mais um grau');
    press('Mais um grau');
    await tick();
    expect(text('.degrees')).toBe('25°');
    expect(text('.says')).toBe('Enviando');
    http.expectNone(STATE);
    await tick(TARGET_DELAY_MS);
    const first = http.expectOne(STATE);
    expect(first.request.body).toEqual({ target: 25 });
    press('Menos um grau');
    await tick(TARGET_DELAY_MS);
    http.expectNone(STATE);
    first.flush(makeUnit('Sala', { state: { target: 25 } }));
    await tick();
    const second = http.expectOne(STATE);
    expect(second.request.body).toEqual({ target: 24 });
    second.flush(makeUnit('Sala', { state: { target: 24 } }));
    await tick();
    expect(text('.says')).toBe('Frio · Ambiente 27°');
  });

  it('turns off once, and a touch while it waits sends nothing', async () => {
    await open([makeUnit('Sala')]);
    press('Desligar Sala');
    await tick();
    const sent = http.expectOne(STATE);
    expect(sent.request.body).toEqual({ power: false });
    press('Ligar Sala');
    await tick(TARGET_DELAY_MS);
    http.expectNone(STATE);
    sent.flush(makeUnit('Sala', { state: { power: false } }));
    await tick();
    http.expectNone(STATE);
    expect(names()).toEqual(['Ligar Sala']);
    expect(text('.says')).toBe('Desligado · Ambiente 27°');
  });

  it('has no degrees to change in a mode without them', async () => {
    await open([makeUnit('Sala', { state: { mode: 'dry', target: null }, can: NO_LIMITS })]);
    expect(names()).toEqual(['Desligar Sala']);
    expect(el.querySelector('.degrees')).toBeNull();
  });

  it('says why a command failed and shows again what the unit had', async () => {
    await open([makeUnit('Sala')]);
    press('Desligar Sala');
    await tick();
    http.expectOne(STATE).error(new ProgressEvent('error'));
    await tick();
    expect(text('[role="alert"]')).toBe('Sem resposta do servidor. Confira a internet.');
    expect(names()).toContain('Desligar Sala');
  });

  it.each([
    ['none', 'Ar Ainda Não Conectado'],
    ['refused', 'Ar Ainda Não Conectado'],
    ['busy', 'Pedidos Demais'],
  ])('has a calm form for the connection "%s"', async (connection, title) => {
    await open([], connection);
    expect(text('.title')).toBe(title);
  });

  it('has a calm form for a unit without connection', async () => {
    await open([makeUnit('Sala', { online: false })]);
    expect(text('.title')).toBe('Ar sem Conexão');
    expect(names()).toEqual(['Tentar de Novo']);
  });

  it('reads again when the person asks after a failure', async () => {
    mount();
    http.expectOne(UNITS).error(new ProgressEvent('error'));
    await tick();
    expect(text('.title')).toBe('Ar Indisponível');
    press('Tentar de Novo');
    http.expectOne(UNITS).flush({ connection: 'ok', units: [makeUnit('Sala')] });
    await tick();
    expect(text('.degrees')).toBe('23°');
  });

  it('offers to try again when a reading fails after a good one', async () => {
    await open([makeUnit('Sala')]);
    bring(false);
    bring(true);
    http.expectOne(UNITS).error(new ProgressEvent('error'));
    await tick();
    expect(text('.title')).toBe('Ar Indisponível');
    expect(names()).toEqual(['Tentar de Novo']);
    press('Tentar de Novo');
    http.expectOne(UNITS).flush({ connection: 'ok', units: [makeUnit('Sala')] });
    await tick();
    expect(text('.degrees')).toBe('23°');
  });

  it('tells the home that the module is off', async () => {
    mount();
    http.expectOne(UNITS).flush(null, { status: 404, statusText: 'Not Found' });
    await tick();
    expect(TestBed.inject(ClimateAvailability).available()).toBe(false);
  });

  it('asks nothing while another card is in front, and reads again when it comes back', async () => {
    fixture = TestBed.createComponent(ClimateHomeCard);
    el = fixture.nativeElement;
    const back = () => document.dispatchEvent(new Event('visibilitychange'));
    fixture.detectChanges();
    back();
    http.expectNone(UNITS);
    bring(true);
    http.expectOne(UNITS).flush({ connection: 'ok', units: [makeUnit('Sala')] });
    await tick();
    bring(false);
    back();
    http.expectNone(UNITS);
    expect(text('.degrees')).toBe('23°');
    bring(true);
    http.expectOne(UNITS).flush({
      connection: 'ok',
      units: [makeUnit('Sala', { state: { target: 20 } })],
    });
    await tick();
    expect(text('.degrees')).toBe('20°');
  });

  it('sends the degrees that were waiting when another card comes', async () => {
    await open([makeUnit('Sala')]);
    press('Mais um grau');
    bring(false);
    http.expectOne(STATE).flush(makeUnit('Sala'));
    await tick(TARGET_DELAY_MS);
    http.expectNone(STATE);
  });

  it('sends the degrees that were waiting when the card leaves', async () => {
    await open([makeUnit('Sala')]);
    press('Mais um grau');
    fixture.destroy();
    http.expectOne(STATE).flush(makeUnit('Sala'));
  });

  it('stops a held key when another card comes, even if the finger never leaves it', async () => {
    await open([makeUnit('Sala')]);
    const down = new Event('pointerdown', { bubbles: true });
    Object.defineProperty(down, 'button', { value: 0 });
    el.querySelector('[aria-label="Mais um grau"]')!.dispatchEvent(down);
    await tick(400);
    expect(text('.degrees')).toBe('24°');
    bring(false);
    http.expectOne(STATE).flush(makeUnit('Sala', { state: { target: 24 } }));
    await tick(2000);
    http.expectNone(STATE);
    expect(text('.degrees')).toBe('24°');
    bring(true);
    http.expectOne(UNITS).flush({
      connection: 'ok',
      units: [makeUnit('Sala', { state: { target: 24 } })],
    });
    await tick(2000);
    http.expectNone(STATE);
    expect(text('.degrees')).toBe('24°');
  });

  describe('when another account comes in place', () => {
    const as = (id: string) =>
      TestBed.inject(SessionState).setUser({ id, email: '', displayName: id, role: 'owner' });

    beforeEach(async () => {
      as('a');
      await open([makeUnit('Sala')]);
    });

    it('shows nothing of the one before and reads again', async () => {
      press('Desligar Sala');
      await tick();
      const late = http.expectOne(STATE);
      as('b');
      await tick();
      expect(names()).toEqual([]);
      http.expectOne(UNITS).flush({ connection: 'ok', units: [makeUnit('Quarto')] });
      await tick();
      expect(text('.name')).toBe('Quarto');
      // The command of the one before, still without an answer, does not hold the keys.
      expect(el.querySelector('.power')!.getAttribute('aria-disabled')).toBeNull();
      late.flush(makeUnit('Sala'));
      await tick();
      expect(text('.name')).toBe('Quarto');
    });

    it('reads only when it comes back to the front', async () => {
      bring(false);
      as('b');
      await tick();
      http.expectNone(UNITS);
      expect(el.textContent).not.toContain('Sala');
      bring(true);
      http.expectOne(UNITS).flush({ connection: 'ok', units: [] });
      await tick();
      expect(text('.title')).toBe('Nenhum Ar Encontrado');
    });

    it.each(['another card comes', 'the card leaves'])('sends nothing that waited: %s', (how) => {
      press('Mais um grau');
      as('b');
      if (how === 'the card leaves') fixture.destroy();
      else bring(false);
      http.expectNone(STATE);
    });
  });
});
