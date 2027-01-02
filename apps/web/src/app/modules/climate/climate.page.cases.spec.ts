import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SessionState } from '../../core/session/session-state';
import { makeUnit } from './climate-test-kit';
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
    // "Mais" reads the energy, which is not what is tested here.
    http.match('/api/v1/climate/energy');
    http.verify();
    vi.useRealTimers();
    localStorage.clear();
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
});
