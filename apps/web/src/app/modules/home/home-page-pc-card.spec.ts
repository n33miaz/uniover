import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ClimateAvailability } from '../../core/modules/climate-availability';
import { ModulePrefs } from '../../core/modules/module-prefs';
import { PcAvailability, PcStatus } from '../../core/modules/pc-availability';
import { SessionState } from '../../core/session/session-state';
import { HomeStatus, HomeStatusPort } from '../../core/status/home-status.port';
import { ClockService } from '../../core/time/clock.service';
import { HomePage } from './home-page';

describe('HomePage', () => {
  const status = signal<HomeStatus>({
    userName: null,
    agent: 'unknown',
    watcher: 'unknown',
    serviceDown: false,
    agentLinked: null,
  });
  const loading = signal(false);
  /**
   * O estado do PC é o da API: aqui um dublê, para o cartão do Controle do PC ser provado em todos os estados. `null` é "a API
   * ainda não respondeu".
   */
  const pcStatus = signal<PcStatus | null>(null);
  const setPc = (available: boolean | null) =>
    pcStatus.set(
      available === null
        ? null
        : { available, online: available, apps: [], capabilities: [], volume: null },
    );
  const pcRefresh = vi.fn(() => Promise.resolve(true));
  /** The air conditioners: off, as in a house whose API answers 404. */
  const climate = { available: signal(false), ask: vi.fn(() => Promise.resolve()) };
  const watch = vi.fn(() => () => undefined);
  /** A escolha da Início é guardada por conta: a do dono que usa a tela nestes testes. */
  const ACCOUNT = 'conta-dono';

  afterEach(() => {
    // A conta identificada deixa dicas no armazenamento, que os outros arquivos de teste dividem.
    localStorage.clear();
  });

  beforeEach(() => {
    localStorage.clear();
    // Por padrão a casa já respondeu que não tem computador com o controle ligado.
    setPc(false);
    pcRefresh.mockClear();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: HomeStatusPort, useValue: { status, loading, watch } },
        { provide: PcAvailability, useValue: { status: pcStatus, refresh: pcRefresh } },
        { provide: ClimateAvailability, useValue: climate },
      ],
    });
    TestBed.inject(ClockService).now.set(new Date('2026-10-18T09:30:00'));
    TestBed.inject(SessionState).setUser({
      id: ACCOUNT,
      email: 'dono@exemplo.com',
      displayName: 'Dono',
      role: 'owner',
    });
  });

  async function render() {
    const fixture = TestBed.createComponent(HomePage);
    await fixture.whenStable();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }
  const titles = (el: HTMLElement) =>
    Array.from(el.querySelectorAll('article h3')).map((h) => h.textContent?.trim());
  const WORKING = ['TV', 'Treino', 'Compras', 'Vídeos'];
  /** O administrador libera estes "em breve" para a Início (por padrão nenhum aparece). */
  const showSoon = (ids: readonly string[]) => TestBed.inject(ModulePrefs).soonVisible.set(ids);

  describe('the PC control card', () => {
    const card = (el: HTMLElement) => el.querySelector<HTMLElement>('article[data-module="pc"]')!;
    const refresh = pcRefresh;
    const memory = (account: string) => `uniover.home.pc.v1.${account}`;

    it('asks the API whether the house has a PC with the control on when the owner opens the Início', async () => {
      await render();
      expect(refresh).toHaveBeenCalledTimes(1);
    });

    it('stays out of the grid when the house has no PC, and is a planned card only if the admin released it', async () => {
      const { el } = await render();
      expect(card(el)).toBeNull();
      showSoon(['pc']);
      const released = await render();
      expect(card(released.el).classList.contains('planned')).toBe(true);
      expect(card(released.el).querySelector('app-home-soon-badge')?.textContent?.trim()).toBe(
        'Em Breve',
      );
      expect(card(released.el).querySelector('a')).toBeNull();
    });

    it('does not draw the card at all (neither active nor planned) while nothing is known, even if released', async () => {
      setPc(null);
      showSoon(['pc']);
      // A leitura segue em andamento (servidor acordando): nem resposta, nem falha.
      pcRefresh.mockImplementationOnce(() => new Promise<boolean>(() => undefined));
      const { el } = await render();
      expect(card(el)).toBeNull();
      // Sem PC conhecido, o cartão "Conectar o PC" NÃO aparece (só aparece quando available === false).
      expect(titles(el)).toEqual(WORKING);
    });

    it('keeps the place of the PC in the bar until the answer, so no icon moves when it comes', async () => {
      const ids = TestBed.inject(ModulePrefs).widgets();
      const pc = ids.find((pref) => pref.id === 'pc')!;
      const others = ids.filter((pref) => pref.id !== 'pc');
      TestBed.inject(ModulePrefs).apply([others[0], pc, ...others.slice(1)]);
      setPc(null);
      pcRefresh.mockImplementationOnce(() => new Promise<boolean>(() => undefined));
      const { fixture, el } = await render();
      const places = () =>
        Array.from(el.querySelectorAll<HTMLElement>('app-home-module-bar li')).map(
          (item) => item.dataset['id'],
        );
      const place = () => el.querySelector('app-home-module-bar [data-id="pc"]')!;
      const before = places();
      expect(before).toEqual(['tv', 'pc', 'training', 'shopping', 'videos']);
      // An empty place: nothing to see, to press or to hear.
      expect(place().childElementCount).toBe(0);
      expect(place().getAttribute('aria-hidden')).toBe('true');
      place().dispatchEvent(
        new PointerEvent('pointerdown', { pointerId: 1, pointerType: 'mouse', bubbles: true }),
      );
      place().dispatchEvent(
        new PointerEvent('pointermove', {
          pointerId: 1,
          pointerType: 'mouse',
          clientX: 40,
          bubbles: true,
        }),
      );
      await fixture.whenStable();
      expect(el.querySelector('app-home-module-bar .held')).toBeNull();

      setPc(true);
      await fixture.whenStable();
      expect(places()).toEqual(before);
      expect(place().querySelector('button')).not.toBeNull();
      expect(place().getAttribute('aria-hidden')).toBeNull();
    });

    it('keeps no place in the bar for a PC that the person hid', async () => {
      TestBed.inject(ModulePrefs).setEnabled('pc', false);
      setPc(null);
      pcRefresh.mockImplementationOnce(() => new Promise<boolean>(() => undefined));
      const { el } = await render();
      expect(el.querySelector('app-home-module-bar [data-id="pc"]')).toBeNull();
    });

    it('draws the card as it is from the first render when this account remembers the last answer', async () => {
      setPc(null);
      pcRefresh.mockImplementationOnce(() => new Promise<boolean>(() => undefined));
      localStorage.setItem(memory(ACCOUNT), 'yes');
      const { el } = await render();
      expect(card(el).classList.contains('planned')).toBe(false);
      expect(card(el).querySelector('app-home-soon-badge')).toBeNull();
      expect(card(el).querySelector('a.card-link')?.getAttribute('href')).toBe('/pc');
      // O cartão ativo entra junto dos que funcionam, antes de qualquer "em breve".
      // WORKING agora inclui 'Vídeos'.
      expect(titles(el)).toEqual([...WORKING, 'PC']);
    });

    it('never shows the card as planned between the remembered "yes" and the API answer', async () => {
      setPc(null);
      showSoon(['pc']);
      localStorage.setItem(memory(ACCOUNT), 'yes');
      pcRefresh.mockImplementationOnce(() => new Promise<boolean>(() => undefined));
      const { fixture, el } = await render();
      const looks = [card(el).className];
      setPc(true);
      await fixture.whenStable();
      looks.push(card(el).className);
      for (const look of looks) expect(look).not.toContain('planned');
    });

    it('lets the API answer win over what was remembered', async () => {
      localStorage.setItem(memory(ACCOUNT), 'yes');
      setPc(false);
      showSoon(['pc']);
      const { el } = await render();
      expect(card(el).classList.contains('planned')).toBe(true);
    });

    it('remembers the answer once the API gives it, per account', async () => {
      setPc(null);
      pcRefresh.mockImplementationOnce(() => {
        setPc(true);
        return Promise.resolve(true);
      });
      await render();
      expect(localStorage.getItem(memory(ACCOUNT))).toBe('yes');
      expect(localStorage.getItem(memory('outra-conta'))).toBeNull();
    });

    it('falls back to "em breve" when the first read ends without an answer and nothing was remembered (no computer is invented)', async () => {
      setPc(null);
      showSoon(['pc']);
      pcRefresh.mockImplementationOnce(() => Promise.resolve(false));
      const { el } = await render();
      expect(card(el).classList.contains('planned')).toBe(true);
      expect(card(el).querySelector('a')).toBeNull();
      expect(localStorage.getItem(memory(ACCOUNT))).toBeNull();
    });

    it('keeps the remembered "yes" when the read ends without an answer', async () => {
      setPc(null);
      localStorage.setItem(memory(ACCOUNT), 'yes');
      pcRefresh.mockImplementationOnce(() => Promise.resolve(false));
      const { el } = await render();
      expect(card(el).querySelector('a.card-link')?.getAttribute('href')).toBe('/pc');
      expect(localStorage.getItem(memory(ACCOUNT))).toBe('yes');
    });

    it('stops being "Em Breve" and opens the module once a PC with the control is known', async () => {
      setPc(true);
      const { el } = await render();
      expect(card(el).classList.contains('planned')).toBe(false);
      expect(card(el).querySelector('app-home-soon-badge')).toBeNull();
      const link = card(el).querySelector('a.card-link')!;
      expect(link.getAttribute('href')).toBe('/pc');
      expect(link.textContent?.trim()).toBe('Abrir PC');
    });

    it('follows the PC as it appears while the screen is open', async () => {
      const { fixture, el } = await render();
      expect(card(el)).toBeNull();
      setPc(true);
      await fixture.whenStable();
      expect(card(el).querySelector('a.card-link')?.getAttribute('href')).toBe('/pc');
    });

    it('does not ask a guest who cannot use the module, forgets what it remembered, and keeps the planned card for them', async () => {
      localStorage.setItem(memory('guest'), 'yes');
      showSoon(['pc']);
      TestBed.inject(SessionState).setUser({
        id: 'guest',
        email: 'g@exemplo.com',
        displayName: 'Raphael',
        role: 'guest',
        permissions: ['module:training'],
      });
      const { el } = await render();
      expect(refresh).not.toHaveBeenCalled();
      expect(card(el).classList.contains('planned')).toBe(true);
      expect(localStorage.getItem(memory('guest'))).toBeNull();
    });

    it('lets a guest who was granted the module use it, and hides the open module from one who was not', async () => {
      setPc(true);
      TestBed.inject(SessionState).setUser({
        id: 'guest',
        email: 'g@exemplo.com',
        displayName: 'Raphael',
        role: 'guest',
        permissions: ['module:pc'],
      });
      const granted = await render();
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(card(granted.el).querySelector('a.card-link')?.getAttribute('href')).toBe('/pc');
      granted.fixture.destroy();

      TestBed.inject(SessionState).setUser({
        id: 'guest',
        email: 'g@exemplo.com',
        displayName: 'Raphael',
        role: 'guest',
        permissions: ['module:training'],
      });
      const refused = await render();
      // Mesmo que o estado diga "disponível", o módulo aberto só aparece a quem tem a permissão.
      expect(card(refused.el)).toBeNull();
    });
  });
});
