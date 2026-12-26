import { DestroyRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import {
  DEFAULT_FULL_WIDTH_NOTICES,
  FULL_WIDTH_NOTICES,
} from '../../core/connectivity/full-width-notices';
import {
  APP_HANDOVER_ENV,
  APP_HANDOVER_NAVIGATE,
  AppHandover,
} from '../../core/native/app-handover/app-handover.service';
import { collectShellData } from '../../core/layout/route-data';
import { INSTALL_ENV } from '../../core/pwa/install-hint.service';
import { SessionState } from '../../core/session/session-state';
import { TvAddApi } from './data/tv-add-api';
import { TvApi } from './data/tv-api';
import { TvAutoCleanup } from './data/tv-auto-cleanup';
import { TvPrefs, tvPrefsStorageKey } from './data/tv-prefs';
import { TvInputs } from './data/tv-inputs';
import { TvSelection } from './data/tv-selection';
import { TvStore } from './data/tv-store';
import { TvPage } from './tv-page';
import { FakeTvStore, createFakeTvStore, makeShortcut, makeTv } from './tv-test-kit';
import { TV_ROUTES } from './tv.routes';

describe('TvPage', () => {
  let store: FakeTvStore;
  let pairApi: {
    hasPcPairingHistory: ReturnType<typeof vi.fn<TvApi['hasPcPairingHistory']>>;
    pair: ReturnType<typeof vi.fn<(code?: string) => Promise<void>>>;
    cancelPair: ReturnType<typeof vi.fn<() => Promise<void>>>;
  };
  let fixture: ReturnType<typeof TestBed.createComponent<TvPage>>;
  let root: HTMLElement;

  const render = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const byLabel = (name: string) =>
    root.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
  /** The one notice line, only while it has something to say. */
  const line = () => root.querySelector<HTMLElement>('.tv-notice.shown');
  const label = () => line()?.querySelector('.label')?.textContent?.trim() ?? null;
  const lineButton = () => line()?.querySelector<HTMLButtonElement>('.act') ?? null;
  const dialogs = () => [...root.querySelectorAll<HTMLDialogElement>('app-tv-panel dialog')];
  /** Os três pontos do cabeçalho abrem o menu; o Apps da TV é uma linha dele. */
  const menuButton = () =>
    root.querySelector<HTMLButtonElement>('.head button[aria-label="Mais opções"]')!;
  const menuRow = (name: string) =>
    [
      ...root.querySelectorAll<HTMLButtonElement>(
        'app-tv-menu button.ui-row, app-tv-menu button.tile',
      ),
    ].find((row) => row.textContent?.includes(name))!;
  /** O caminho de quem usa a tela: abre o menu e toca na linha. O menu sai antes de o painel abrir (um modal por vez). */
  const openApps = async () => {
    menuButton().click();
    await render();
    menuRow('Apps da TV').click();
    await render();
    await render();
  };
  /** O caminho de quem usa a tela: abre o menu e toca numa linha de ação na TV; o menu sai e a ação roda. */
  const chooseOnTv = async (name: string) => {
    menuButton().click();
    await render();
    menuRow(name).click();
    await render();
    await render();
  };
  const titleButton = () => root.querySelector<HTMLButtonElement>('h1 button')!;
  const customizeSheet = () => root.querySelector<HTMLElement>('app-tv-customize-sheet dialog');

  beforeEach(async () => {
    localStorage.clear();
    store = createFakeTvStore();
    pairApi = {
      hasPcPairingHistory: vi.fn<TvApi['hasPcPairingHistory']>().mockResolvedValue(false),
      pair: vi.fn<(code?: string) => Promise<void>>().mockResolvedValue(undefined),
      cancelPair: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: TvStore, useValue: store },
        { provide: TvApi, useValue: pairApi },
        // O passo a passo "Conectar nova TV" lê os PCs ao abrir; aqui só importa que ele abre e fecha.
        { provide: TvAddApi, useValue: { pcs: vi.fn().mockResolvedValue([]) } },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: 'tv-page-user',
      email: 'tv@example.com',
      displayName: 'TV',
    });
    fixture = TestBed.createComponent(TvPage);
    root = fixture.nativeElement;
    await render();
  });

  afterEach(() => {
    TestBed.inject(TvPrefs).reset();
    localStorage.clear();
  });

  describe('continuing in the installed app', () => {
    const navigate = vi.fn<(url: string) => void>();
    const okKey = () => root.querySelector<HTMLButtonElement>('app-directional-ring .ok')!;

    beforeEach(async () => {
      navigate.mockClear();
      history.replaceState(null, '', '/tv');
      fixture.destroy();
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          provideRouter([]),
          { provide: TvStore, useValue: store },
          { provide: TvApi, useValue: pairApi },
          { provide: TvAddApi, useValue: { pcs: vi.fn().mockResolvedValue([]) } },
          {
            provide: APP_HANDOVER_ENV,
            useValue: {
              userAgent:
                'Mozilla/5.0 (Linux; Android 14; Pixel 7) Chrome/126.0.0.0 Mobile Safari/537.36',
              topLevel: true,
              automated: false,
            },
          },
          { provide: APP_HANDOVER_NAVIGATE, useValue: navigate },
        ],
      });
      store.tvs.set([makeTv('tv-1')]);
      fixture = TestBed.createComponent(TvPage);
      root = fixture.nativeElement;
      document.body.append(root);
      await render();
    });
    afterEach(() => {
      root.remove();
      history.replaceState(null, '', '/');
    });

    it('takes the first tap on a key, and the second one is for the TV', () => {
      okKey().click();
      expect(navigate).toHaveBeenCalledTimes(1);
      expect(store.sendKey).not.toHaveBeenCalled();
      okKey().click();
      expect(navigate).toHaveBeenCalledTimes(1);
      expect(store.sendKey).toHaveBeenCalledExactlyOnceWith('OK');
    });

    it('takes it on the power button too, and never on the menu', async () => {
      menuButton().click();
      await render();
      expect(root.querySelector('app-tv-menu')).not.toBeNull();
      expect(navigate).not.toHaveBeenCalled();
      byLabel('Desligar a TV').click();
      await render();
      expect(navigate).toHaveBeenCalledTimes(1);
      expect(root.querySelector('app-power-sheet')).toBeNull();
    });

    it('takes it with the PC off, before the retry of the keys', () => {
      store.pcOff.set(true);
      okKey().click();
      expect(navigate).toHaveBeenCalledTimes(1);
    });
  });

  it('takes the mark of a browser without the app out of the address, along with an old panel address', async () => {
    fixture.destroy();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'tv', children: TV_ROUTES }]),
        { provide: TvStore, useValue: store },
        { provide: TvApi, useValue: pairApi },
      ],
    });
    const cameBack = vi.spyOn(TestBed.inject(AppHandover), 'cameBack');
    const harness = await RouterTestingHarness.create('/tv?painel=apps&sem-app=1&x=1');
    await harness.fixture.whenStable();
    expect(cameBack).toHaveBeenCalledTimes(1);
    expect(TestBed.inject(Router).url).toBe('/tv?x=1');
  });

  it('starts the store when it is created and stops it when it is destroyed', () => {
    expect(store.start).toHaveBeenCalledTimes(1);
    expect(store.stop).not.toHaveBeenCalled();
    fixture.destroy();
    expect(store.stop).toHaveBeenCalledTimes(1);
  });

  describe('screen wake lock', () => {
    let release: ReturnType<typeof vi.fn<() => Promise<void>>>;
    let request: ReturnType<typeof vi.fn<() => Promise<unknown>>>;

    beforeEach(() => {
      release = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
      request = vi
        .fn<() => Promise<unknown>>()
        .mockResolvedValue({ release, addEventListener: () => undefined });
      Object.defineProperty(navigator, 'wakeLock', { value: { request }, configurable: true });
      // The page of the outer setup was created before the browser had the API.
      fixture.destroy();
    });

    afterEach(() => {
      Reflect.deleteProperty(navigator, 'wakeLock');
    });

    const open = async () => {
      fixture = TestBed.createComponent(TvPage);
      root = fixture.nativeElement;
      await render();
    };

    it('requests a screen wake lock while a TV remote is shown', async () => {
      store.tvs.set([makeTv('tv-1')]);
      await open();
      expect(request).toHaveBeenCalledTimes(1);
      expect(request).toHaveBeenCalledWith('screen');
    });

    it('requests none when the preference is off', async () => {
      store.tvs.set([makeTv('tv-1')]);
      TestBed.inject(TvPrefs).set({ keepAwake: false });
      await open();
      expect(request).not.toHaveBeenCalled();
    });

    it('requests none while there is no TV or the first reading is still loading', async () => {
      store.tvs.set([]);
      store.status.set('unconfigured');
      await open();
      store.tvs.set([makeTv('tv-1')]);
      store.status.set('loading');
      await render();
      expect(request).not.toHaveBeenCalled();
    });

    it('releases it under the help guides and takes it again when they close', async () => {
      store.tvs.set([makeTv('tv-1')]);
      await open();
      await chooseOnTv('Ajuda');
      expect(release).toHaveBeenCalledTimes(1);
      root.querySelector<HTMLButtonElement>('app-tv-panel button[aria-label="Fechar"]')!.click();
      await render();
      expect(request).toHaveBeenCalledTimes(2);
    });

    it('releases it when the person turns the preference off', async () => {
      store.tvs.set([makeTv('tv-1')]);
      await open();
      TestBed.inject(TvPrefs).set({ keepAwake: false });
      await render();
      expect(release).toHaveBeenCalledTimes(1);
    });

    it('releases it when the page is left', async () => {
      store.tvs.set([makeTv('tv-1')]);
      await open();
      fixture.destroy();
      expect(release).toHaveBeenCalledTimes(1);
    });
  });

  it('looks after the memory of the TV of this phone while the page is open', async () => {
    fixture.destroy();
    const start = vi.spyOn(TestBed.inject(TvAutoCleanup), 'start');
    fixture = TestBed.createComponent(TvPage);
    root = fixture.nativeElement;
    await render();
    expect(start).toHaveBeenCalledExactlyOnceWith(fixture.componentRef.injector.get(DestroyRef));
  });

  describe('volume buttons of the phone', () => {
    interface Press {
      key: 'up' | 'down';
      repeat: boolean;
    }
    let listeners: Set<(event: Press) => void>;
    let setEnabled: ReturnType<typeof vi.fn<(options: { enabled: boolean }) => Promise<unknown>>>;
    const isOn = () => setEnabled.mock.lastCall?.[0].enabled ?? false;
    const press = (key: Press['key'], repeat = false) =>
      listeners.forEach((listener) => listener({ key, repeat }));
    const volumeSwitch = () =>
      root.querySelector<HTMLInputElement>('app-tv-panel input[aria-labelledby="tv-volume-keys"]');

    beforeEach(() => {
      listeners = new Set();
      setEnabled = vi
        .fn<(options: { enabled: boolean }) => Promise<unknown>>()
        .mockResolvedValue(undefined);
      const addListener = (_name: string, listener: (event: Press) => void) => {
        listeners.add(listener);
        return { remove: () => listeners.delete(listener) };
      };
      Object.defineProperty(window, 'Capacitor', {
        value: { Plugins: { UniOverVolume: { setEnabled, addListener } } },
        configurable: true,
      });
      // The page of the outer setup was created in a browser.
      fixture.destroy();
      store.tvs.set([makeTv('tv-1')]);
    });

    afterEach(() => {
      fixture.destroy();
      Reflect.deleteProperty(window, 'Capacitor');
      Reflect.deleteProperty(document, 'visibilityState');
    });

    const open = async () => {
      fixture = TestBed.createComponent(TvPage);
      root = fixture.nativeElement;
      await render();
    };
    const show = (state: 'visible' | 'hidden') => {
      Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    };

    it('sends the volume keys of the TV', async () => {
      await open();
      expect(isOn()).toBe(true);
      press('up');
      press('down');
      expect(store.sendKey.mock.calls).toEqual([['VOLUME_UP'], ['VOLUME_DOWN']]);
    });

    it('takes the buttons only while the TV is connected', async () => {
      store.status.set('loading');
      await open();
      expect(setEnabled).not.toHaveBeenCalled();
      store.status.set('hot');
      await render();
      expect(isOn()).toBe(true);
      store.status.set('tv-unreachable');
      await render();
      expect(isOn()).toBe(false);
      store.status.set('hot');
      store.canSend.set(false);
      await render();
      expect(isOn()).toBe(false);
    });

    it('gives them back while the page is hidden and when it is left', async () => {
      await open();
      show('hidden');
      expect(isOn()).toBe(false);
      show('visible');
      expect(isOn()).toBe(true);
      fixture.destroy();
      expect(isOn()).toBe(false);
      expect(listeners.size).toBe(0);
    });

    it('gives them back under the help guides', async () => {
      await open();
      await chooseOnTv('Ajuda');
      expect(isOn()).toBe(false);
    });

    it('skips repeats while too many keys wait for the TV, never a new press', async () => {
      await open();
      store.inFlightKeys.set(3);
      press('up', true);
      expect(store.sendKey).not.toHaveBeenCalled();
      press('up');
      expect(store.sendKey).toHaveBeenCalledTimes(1);
    });

    it('stops repeating after a failure until the next press', async () => {
      await open();
      store.sendKey.mockResolvedValueOnce(false);
      press('up');
      await render();
      press('up', true);
      expect(store.sendKey).toHaveBeenCalledTimes(1);
      press('up');
      press('up', true);
      expect(store.sendKey).toHaveBeenCalledTimes(3);
    });

    it('has a switch in the menu, on by default and remembered on the device', async () => {
      await open();
      menuButton().click();
      await render();
      expect(volumeSwitch()!.checked).toBe(true);
      volumeSwitch()!.click();
      await render();
      expect(isOn()).toBe(false);

      fixture.destroy();
      setEnabled.mockClear();
      await open();
      expect(setEnabled).not.toHaveBeenCalled();
      menuButton().click();
      await render();
      expect(volumeSwitch()!.checked).toBe(false);
      volumeSwitch()!.click();
      await render();
      expect(isOn()).toBe(true);
    });

    it('shows no switch in a browser', async () => {
      Reflect.deleteProperty(window, 'Capacitor');
      await open();
      menuButton().click();
      await render();
      expect(root.querySelector('app-tv-menu')).not.toBeNull();
      expect(volumeSwitch()).toBeNull();
    });
  });

  describe('header', () => {
    it('has back and menu on the left, the name TV as the h1 in the middle, and state dot and power on the right', () => {
      const back = root.querySelector('a.back')!;
      expect(back.getAttribute('href')).toBe('/');
      expect(back.getAttribute('aria-label')).toBe('Voltar ao Início');
      const h1 = root.querySelector('h1')!;
      expect(h1.textContent?.trim()).toBe('TV');
      // O ponto fica fora do título: o nome do botão não vira parte do nome do título.
      expect(h1.querySelector('app-status-indicator')).toBeNull();
      expect(byLabel('Desligar a TV')).not.toBeNull();
      // O ponto fica colado à esquerda do desligar, e os dois fecham o lado direito.
      expect(
        [...root.querySelectorAll('.head .actions > *')].map(
          (el) => el.getAttribute('aria-label') ?? el.tagName.toLowerCase(),
        ),
      ).toEqual(['app-status-indicator', 'Desligar a TV']);
      expect(
        [...root.querySelectorAll('.head .lead > *')].map((b) => b.getAttribute('aria-label')),
      ).toEqual(['Voltar ao Início', 'Mais opções']);
    });

    it('lays the header out as the left group, the name and the right group, in that order', () => {
      const head = root.querySelector('.head')!;
      expect([...head.children].map((el) => el.className.split(' ')[0])).toEqual([
        'lead',
        'name',
        'actions',
      ]);
    });

    it('draws the menu as three dots in a column, with an accessible name that says it is a dialog', () => {
      const menu = menuButton();
      expect(menu.getAttribute('aria-label')).toBe('Mais opções');
      expect(menu.getAttribute('aria-haspopup')).toBe('dialog');
      expect(menu.classList.contains('circle')).toBe(true);
      expect(menu.textContent?.trim()).toBe('');
      // Três pontos, um sobre o outro (mesmo x, y diferentes): três círculos no traço do ícone.
      const path = menu.querySelector('app-tv-icon path')!.getAttribute('d')!;
      expect(path.match(/M/g)).toHaveLength(3);
      expect(path).toContain('a1.25 1.25');
      expect(path.match(/M10\.75 \d+/g)).toHaveLength(3);
    });

    it('has no settings gear in the header: Configurações is reached only from Início', () => {
      expect(root.querySelector('.head a.settings')).toBeNull();
      expect(root.querySelector('.head a[href="/ajustes"]')).toBeNull();
      expect(root.querySelector('.head app-gear-icon')).toBeNull();
    });

    it('draws back as a plain arrow in a 44 px circle, with no text beside it', () => {
      const back = root.querySelector('a.back')!;
      expect(back.classList.contains('circle')).toBe(true);
      expect(back.textContent?.trim()).toBe('');
      // A seta do conjunto único de ícones (o mesmo traço das teclas), com a animação de voltar ao toque.
      const svg = back.querySelector('app-tv-icon svg')!;
      expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
      expect(svg.getAttribute('aria-hidden')).toBe('true');
      expect(svg.querySelector('path')?.getAttribute('d')).toBe('M19 12H5 M11 6l-6 6 6 6');
      expect(back.getAttribute('data-fx')).toBe('back');
    });

    it('gives back, the menu and power the same 44 px target, and only the menu goes without a background', () => {
      const circles = [...root.querySelectorAll('.head .circle')];
      expect(circles).toHaveLength(3);
      expect(circles.map((c) => c.getAttribute('aria-label'))).toEqual([
        'Voltar ao Início',
        'Mais opções',
        'Desligar a TV',
      ]);
      expect(circles.map((c) => c.classList.contains('bare'))).toEqual([false, true, false]);
    });

    it('no longer has the connected and hibernation pills, nor any chip row', () => {
      expect(root.querySelector('.chips, .chip')).toBeNull();
      expect(root.textContent).not.toContain('hiberna em');
      expect(root.textContent).not.toMatch(/\bconectada\b/);
    });

    it('has no tab bar and no router outlet: the control is the only screen', () => {
      expect(root.querySelector('router-outlet')).toBeNull();
      expect(root.querySelector('nav, [role="tablist"]')).toBeNull();
      expect(root.querySelector('app-tv-control')).not.toBeNull();
    });

    it('shows the reason under the header when the buttons are off', async () => {
      store.canSend.set(false);
      store.disabledReason.set(
        'O computador que controla a TV está desligado, então os botões não funcionam agora.',
      );
      await render();
      expect(line()?.textContent).toContain('computador que controla a TV está desligado');
      expect(root.querySelector<HTMLButtonElement>('.power')!.disabled).toBe(true);
    });
  });

  describe('link state', () => {
    it.each([
      'pc_offline',
      'tv_off',
      'tv_standby',
      'tv_sleep',
      'tv_unresponsive',
      'ready',
      'unknown',
      null,
    ] as const)('shows no sentence under the header for the link "%s"', async (state) => {
      store.linkState.set(state);
      await render();
      expect(root.querySelector('.link-state')).toBeNull();
      for (const text of [
        'PC desligado ou sem conexão',
        'TV desligada',
        'TV em standby',
        'TV no Modo Dormir',
        'A TV não responde ao PC',
        'Tudo pronto',
        'Estado da TV sem confirmação',
      ]) {
        expect(root.textContent).not.toContain(text);
      }
      // The status dot next to power keeps telling the state.
      expect(root.querySelector('.actions app-status-indicator')).not.toBeNull();
    });

    it('puts no label under the name of the TV', () => {
      expect([...root.querySelector('.head .name')!.children].map((el) => el.tagName)).toEqual([
        'H1',
      ]);
      expect(root.textContent).not.toContain('Direto');
    });
  });

  describe('notices', () => {
    it('draws a failure as an alert, and only speaks what went well', async () => {
      store.notice.set({ kind: 'error', text: 'Algumas teclas foram ignoradas.' });
      await render();
      expect(label()).toBe('Toque de Novo');
      expect(line()!.querySelector('[role="alert"]')?.textContent).toContain(
        'Algumas teclas foram ignoradas.',
      );

      store.notice.set({ kind: 'info', text: 'Texto enviado para a TV.' });
      await render();
      expect(line()).toBeNull();
      const spoken = [...root.querySelectorAll('.ui-visually-hidden[role="status"]')];
      expect(spoken.map((item) => item.textContent?.trim())).toContain('Texto enviado para a TV.');

      store.notice.set(null);
      await render();
      expect(line()).toBeNull();
    });

    it('with a panel open the same line shows the failure, and the panel is what speaks it', async () => {
      await openApps();
      store.notice.set({ kind: 'error', text: 'Algumas teclas foram ignoradas.' });
      await render();
      expect(label()).toBe('Toque de Novo');
      expect(root.querySelector('app-tv-panel [role="alert"]')?.textContent?.trim()).toBe(
        'Algumas teclas foram ignoradas.',
      );
    });

    it('keeps the room of the line with or without a notice, and only where the control is', async () => {
      expect(root.querySelector('.notice-room')).not.toBeNull();
      store.notice.set({ kind: 'error', text: 'Falhou.' });
      await render();
      expect(root.querySelectorAll('.notice-room')).toHaveLength(1);
      store.notice.set(null);
      store.status.set('unconfigured');
      await render();
      expect(root.querySelector('.notice-room')).toBeNull();
    });
  });

  describe('states of the TV', () => {
    const unconfigure = async () => {
      store.status.set('unconfigured');
      store.canSend.set(false);
      store.disabledReason.set('Nenhum computador foi configurado para controlar a TV.');
      await render();
    };

    it('without a TV configured, the owner gets an empty state with one action, "Configurar TV", in place of the control', async () => {
      await unconfigure();
      expect(root.querySelector('app-tv-control, app-tv-view-only')).toBeNull();
      expect(line()).toBeNull();
      const empty = root.querySelector('.empty')!;
      expect(empty.querySelector('h2')?.textContent?.trim()).toBe('Nenhuma TV configurada');
      const actions = empty.querySelectorAll('a, button');
      expect(actions).toHaveLength(1);
      expect(actions[0].textContent?.trim()).toBe('Configurar TV');
      expect(actions[0].getAttribute('href')).toBe('/tv/configurar');
      // Sem comandos no estado de configuração.
      expect(
        root.querySelectorAll('button.round, button.pill-btn, button.seg, button.num'),
      ).toHaveLength(0);
    });

    it('without a TV configured, whoever cannot choose the computer gets one sentence and no button', async () => {
      TestBed.inject(SessionState).setUser({
        id: 'g',
        email: 'g@example.com',
        displayName: 'Gi',
        role: 'guest',
        permissions: ['module:tv', 'tv:control'],
      });
      await unconfigure();
      const empty = root.querySelector('.empty')!;
      expect(empty.querySelector('h2')?.textContent?.trim()).toBe('Nenhuma TV configurada');
      expect(empty.textContent).toContain('Peça a quem administra o app para configurar a TV.');
      expect(empty.querySelector('a, button')).toBeNull();
    });

    it('the control comes back by itself when a TV is configured', async () => {
      await unconfigure();
      store.status.set('hot');
      store.canSend.set(true);
      store.disabledReason.set(null);
      await render();
      expect(root.querySelector('.empty')).toBeNull();
      expect(root.querySelector('app-tv-control')).not.toBeNull();
    });

    const reportNoTv = (status: 'agent-off' | 'unconfigured') => {
      store.tvs.set([]);
      store.status.set(status);
      store.canSend.set(false);
      store.disabledReason.set('O computador que controla a TV está desligado.');
      store.linkState.set('pc_offline');
    };

    it('offers to connect a TV when no TV or paired PC exists', async () => {
      reportNoTv('agent-off');
      await render();

      const empty = root.querySelector('.empty');
      expect(empty?.querySelector('h2')?.textContent?.trim()).toBe('Nenhuma TV Conectada');
      const actions = empty?.querySelectorAll('a, button');
      expect(actions).toHaveLength(1);
      expect(actions?.[0].textContent?.trim()).toBe('Conectar nova TV');
      expect(actions?.[0].classList.contains('primary')).toBe(true);
      expect(
        root.querySelector(
          'app-tv-control, app-tv-view-only, app-status-indicator, .power, .tv-notice.shown, .notice-room, .link-state, .seal',
        ),
      ).toBeNull();
      expect(root.querySelector('.head button')).toBeNull();
      expect(pairApi.hasPcPairingHistory).toHaveBeenCalledTimes(1);
    });

    it('opens the step by step from the empty state, and it stays when the TV arrives', async () => {
      reportNoTv('agent-off');
      await render();
      root.querySelector<HTMLButtonElement>('.empty button')!.click();
      await render();
      expect(root.querySelector('app-tv-panel h2')?.textContent?.trim()).toBe('Conectar nova TV');
      expect(root.querySelector('app-tv-add-flow')).not.toBeNull();

      store.tvs.set([makeTv('tv1')]);
      store.status.set('hot');
      await render();
      expect(root.querySelector('.empty')).toBeNull();
      expect(root.querySelector('app-tv-add-flow')).not.toBeNull();
    });

    it('restores the controls when the TV and its PC become available', async () => {
      reportNoTv('agent-off');
      await render();
      expect(root.querySelector('.empty button')).not.toBeNull();

      store.tvs.set([makeTv('tv1')]);
      store.status.set('hot');
      store.canSend.set(true);
      store.disabledReason.set(null);
      store.linkState.set('ready');
      await render();

      expect(root.querySelector('.empty')).toBeNull();
      expect(root.querySelector('app-tv-control')).not.toBeNull();
    });

    it('offers to connect a TV when the API reports no TV configuration and no paired PC', async () => {
      reportNoTv('unconfigured');
      await render();

      expect(root.querySelector('.empty button')?.textContent?.trim()).toBe('Conectar nova TV');
    });

    it('keeps TV setup available when a PC is paired but no TV is configured', async () => {
      pairApi.hasPcPairingHistory.mockResolvedValue(true);
      reportNoTv('agent-off');
      await render();

      expect(root.querySelector('.empty a')?.getAttribute('href')).toBe('/tv/configurar');
      expect(pairApi.hasPcPairingHistory).toHaveBeenCalledTimes(1);
    });

    it('keeps TV setup available when checking for paired PCs fails', async () => {
      pairApi.hasPcPairingHistory.mockRejectedValue(new Error('unavailable'));
      reportNoTv('unconfigured');
      await render();

      expect(root.querySelector('.empty a')?.getAttribute('href')).toBe('/tv/configurar');
    });

    it('gives a guest without a configured TV guidance and no connection action', async () => {
      TestBed.inject(SessionState).setUser({
        id: 'g',
        email: 'g@example.com',
        displayName: 'Gi',
        role: 'guest',
        permissions: ['module:tv', 'tv:control'],
      });
      reportNoTv('agent-off');
      await render();

      const empty = root.querySelector('.empty');
      expect(empty?.textContent).toContain('Peça a quem administra o app para configurar a TV.');
      expect(empty?.querySelector('a, button')).toBeNull();
      expect(pairApi.hasPcPairingHistory).not.toHaveBeenCalled();
    });

    it('keeps an offline TV when the agent slug is hidden from the guest', async () => {
      TestBed.inject(SessionState).setUser({
        id: 'g',
        email: 'g@example.com',
        displayName: 'Gi',
        role: 'guest',
        permissions: ['module:tv', 'tv:control'],
      });
      reportNoTv('agent-off');
      store.tvs.set([makeTv('tv1', { agentSlug: null, online: false })]);
      await render();

      expect(root.querySelector('.empty')).toBeNull();
      expect(root.querySelector('app-tv-control')).not.toBeNull();
      expect(line()).not.toBeNull();
      expect(pairApi.hasPcPairingHistory).not.toHaveBeenCalled();
    });

    it('shows the owner an unpaired-TV state with a button that opens the pairing sheet, only on tap', async () => {
      store.status.set('not-paired');
      store.canSend.set(false);
      store.disabledReason.set('A TV não está pareada.');
      await render();

      expect(label()).toBe('Pareie a TV');
      expect(line()!.textContent).toContain('Sem pareamento válido com a TV.');
      // Um botão (nada de ir para o guia geral) e a folha só existe depois do toque, sem falar com a API.
      expect(line()!.querySelector('a')).toBeNull();
      const action = lineButton()!;
      expect(action.textContent?.trim()).toBe('Parear');
      expect(root.querySelector('app-tv-pair-sheet')).toBeNull();
      expect(pairApi.pair).not.toHaveBeenCalled();

      action.click();
      await render();
      const sheet = root.querySelector<HTMLDialogElement>('app-tv-pair-sheet dialog')!;
      expect(sheet.hasAttribute('open')).toBe(true);
      expect(sheet.querySelector('h2')?.textContent).toBe('Parear a TV');
      // Abrir a folha ainda não pede nada à TV: o código só sai no "Mostrar Código".
      expect(pairApi.pair).not.toHaveBeenCalled();
    });

    it('keeps the pairing sheet open when the TV comes back, so the person sees it finish', async () => {
      store.status.set('not-paired');
      await render();
      lineButton()!.click();
      await render();

      store.status.set('hot');
      await render();

      expect(line()).toBeNull();
      expect(root.querySelector('app-tv-pair-sheet dialog')).not.toBeNull();
    });

    describe('to an account that is not the administrator', () => {
      const signIn = async (tvId: string | null, permissions: string[]) => {
        store.tvs.set([makeTv('casa', { isDefault: true })]);
        const pcs = TestBed.inject(TvAddApi).pcs as unknown as ReturnType<typeof vi.fn>;
        pcs.mockResolvedValue([{ slug: 'pc-ana', name: 'pc-da-ana', online: true, tvId }]);
        TestBed.inject(SessionState).setUser({
          id: 'ana',
          email: 'ana@example.com',
          displayName: 'Ana',
          role: 'guest',
          permissions,
        });
        store.status.set('not-paired');
        await render();
        await render();
      };

      it('offers re-pairing when an own PC drives the TV, and closes it with the account', async () => {
        await signIn('casa', ['module:tv', 'tv:control']);
        lineButton()!.click();
        await render();
        expect(root.querySelector('app-tv-pair-sheet')).not.toBeNull();

        TestBed.inject(SessionState).setUser({
          id: 'bia',
          email: 'bia@example.com',
          displayName: 'Bia',
          role: 'guest',
          permissions: ['module:tv', 'tv:control'],
        });
        await render();
        expect(root.querySelector('app-tv-pair-sheet')).toBeNull();
      });

      it.each([
        ['the TV is only shared with it', 'outra', ['module:tv', 'tv:control']],
        ['the own PC has no TV', null, ['module:tv', 'tv:control']],
        ['it may not ask the TV for a code', 'casa', ['module:tv']],
      ] as const)('does not offer it when %s', async (_name, tvId, permissions) => {
        await signIn(tvId, [...permissions]);
        expect(label()).toBe('Fale com o Dono');
        expect(lineButton()).toBeNull();
      });
    });

    it('does not offer re-pairing to a guest', async () => {
      TestBed.inject(SessionState).setUser({
        id: 'g',
        email: 'g@example.com',
        displayName: 'Gi',
        role: 'guest',
        permissions: ['module:tv', 'tv:control'],
      });
      store.status.set('not-paired');
      store.canSend.set(false);
      await render();

      expect(label()).toBe('Fale com o Dono');
      expect(line()!.querySelector('a, button')).toBeNull();
      expect(line()!.textContent).toContain('Peça a quem administra o app para parear a TV.');
    });

    it('with the agent off the control stays, dimmed, and the one action is to try again', async () => {
      store.status.set('agent-off');
      store.canSend.set(false);
      store.disabledReason.set(
        'O computador que controla a TV está desligado, então os botões não funcionam agora.',
      );
      await render();
      expect(root.querySelector('app-tv-control')).not.toBeNull();
      expect(label()).toBe('Falha ao Conectar');
      expect(line()!.textContent).toContain('computador que controla a TV está desligado');
      expect(lineButton()!.textContent?.trim()).toBe('Tentar');

      lineButton()!.click();
      await render();
      expect(store.refresh).toHaveBeenCalledTimes(1);
      expect(store.wake).toHaveBeenCalled();
    });

    it('when the PC cannot reach the TV the buttons stay on and one tap asks the PC to look for it', async () => {
      store.status.set('tv-unreachable');
      store.canSend.set(true);
      store.disabledReason.set('O PC não alcança a TV. Veja se ela está ligada.');
      await render();
      expect(byLabel('Mudo').disabled).toBe(false);
      expect(label()).toBe('TV sem Resposta');
      expect(line()!.textContent).toContain('O PC não alcança a TV');
      lineButton()!.click();
      await render();
      expect(store.refresh).toHaveBeenCalledTimes(1);
      expect(store.wake).toHaveBeenCalled();
    });

    it('when only the accept on the TV is missing the action asks the TV, not a new search', async () => {
      store.status.set('permission-needed');
      store.canSend.set(true);
      store.disabledReason.set('Falta escolher Permitir na tela da TV.');
      await render();
      expect(label()).toBe('Aceite na TV');
      expect(line()!.textContent).toContain('Permitir');
      const buttons = line()!.querySelectorAll<HTMLButtonElement>('button');
      expect(Array.from(buttons, (button) => button.textContent?.trim())).toEqual(['Pedir']);
      buttons[0].click();
      await render();
      expect(store.askPermission).toHaveBeenCalledTimes(1);
      expect(store.refresh).not.toHaveBeenCalled();
    });

    it('with the PC of this TV off, names the TV that answers and switches only when asked', async () => {
      const other = makeTv('tv2', { nickname: 'Quarto' });
      store.tvs.set([makeTv('tv1', { online: false }), other]);
      store.status.set('pc-off');
      store.pcOff.set(true);
      await render();
      expect(label()).toBe('Falha ao Conectar');

      store.otherTv.set(other);
      await render();
      expect(label()).toBe('Outra TV Ligada');
      expect(line()!.textContent).toContain('Outra TV está disponível: Quarto.');
      expect(lineButton()!.getAttribute('aria-label')).toBe('Usar Quarto');
      expect(store.selectTv).not.toHaveBeenCalled();
      lineButton()!.click();
      expect(store.selectTv).toHaveBeenCalledExactlyOnceWith('tv2');
    });

    it('offers no retry when the network is the problem or the TV is starting, which fix themselves', async () => {
      for (const [status, text] of [
        ['offline', 'Sem Conexão'],
        ['tv-waking', 'Ligando'],
      ] as const) {
        store.status.set(status);
        store.canSend.set(status === 'tv-waking');
        store.disabledReason.set('Um motivo longo.');
        await render();
        expect(label(), status).toBe(text);
        expect(line()!.textContent, status).toContain('Um motivo longo.');
        expect(line()!.querySelector('button'), status).toBeNull();
        expect(line()!.querySelector('.run') !== null, status).toBe(status === 'tv-waking');
        expect(root.querySelector('.tv')!.classList.contains('waiting'), status).toBe(true);
        expect(root.querySelector('.tv')!.classList.contains('pc-off'), status).toBe(false);
      }
    });

    it('dims every command while the remote cannot send, and keeps the menu, which sends nothing', async () => {
      store.status.set('agent-off');
      store.canSend.set(false);
      store.disabledReason.set(
        'O computador que controla a TV está desligado, então os botões não funcionam agora.',
      );
      await render();
      expect(root.querySelector<HTMLButtonElement>('.power')!.disabled).toBe(true);
      expect(byLabel('Mudo').disabled).toBe(true);
      expect(byLabel('Teclado').classList.contains('off')).toBe(true);
      expect(menuButton().disabled).toBe(false);
    });
  });

  describe('a TV without a PC', () => {
    const show = async (status: 'app-only' | 'app-unpaired') => {
      store.tvs.set([makeTv('casa'), makeTv('sala', { appOnly: true, agentSlug: null })]);
      store.selectTv('sala');
      store.canSend.set(false);
      store.disabledReason.set('motivo');
      store.status.set(status);
      await render();
    };
    const empty = () => root.querySelector<HTMLElement>('.empty');

    it('says where it works when this is not the app, and offers nothing that would not', async () => {
      await show('app-only');
      expect(empty()?.textContent).toContain('app Android');
      expect(empty()?.textContent).toContain('mesma rede');
      expect(empty()?.querySelector('button, a')).toBeNull();
      expect(root.querySelector('app-tv-control')).toBeNull();
      expect(line()).toBeNull();
      // The other TVs are still one tap away.
      expect(titleButton().getAttribute('aria-label')).toContain('trocar de TV');
    });

    it('offers the app in an Android browser, and tells which network the phone needs', async () => {
      fixture.destroy();
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          provideRouter([]),
          { provide: TvStore, useValue: store },
          { provide: TvApi, useValue: pairApi },
          { provide: INSTALL_ENV, useValue: { userAgent: 'Linux; Android 14' } },
        ],
      });
      fixture = TestBed.createComponent(TvPage);
      root = fixture.nativeElement;
      await show('app-only');
      const get = empty()?.querySelector('a');
      expect(get?.textContent?.trim()).toBe('Baixar o app');
      expect(get?.getAttribute('href')).toBe('/instalar');
      expect(empty()?.querySelector('p')?.textContent?.trim()).toBe(
        'Esta TV funciona só pelo app Android, num celular na mesma rede que ela.',
      );
    });

    it('pairs this phone from one button, and the sheet stays to the end', async () => {
      await show('app-unpaired');
      const pair = empty()!.querySelector<HTMLButtonElement>('button')!;
      expect(pair.textContent?.trim()).toBe('Parear este celular');
      expect(root.querySelector('app-tv-pair-sheet')).toBeNull();
      pair.click();
      await render();
      expect(root.querySelector('app-tv-pair-sheet dialog')).not.toBeNull();
      store.status.set('hot');
      await render();
      expect(root.querySelector('app-tv-pair-sheet dialog')).not.toBeNull();
      expect(root.querySelector('app-tv-control')).not.toBeNull();
    });
  });

  describe('PC Desligado', () => {
    const pcOff = async () => {
      store.tvs.set([makeTv('tv1', { online: false })]);
      store.status.set('pc-off');
      store.pcOff.set(true);
      store.canSend.set(false);
      store.disabledReason.set('PC Desligado desde 28/10 19:24');
      await render();
    };

    it('the Teclado key drops its highlight when its panel closes after the PC went off', async () => {
      const key = byLabel('Teclado');
      key.click();
      await render();
      expect(key.getAttribute('aria-expanded')).toBe('true');
      await pcOff();
      root.querySelector<HTMLButtonElement>('app-tv-keyboard button[aria-label="Fechar"]')!.click();
      await render();
      expect(root.querySelector('app-tv-keyboard')).toBeNull();
      expect(key.classList.contains('open')).toBe(false);
      expect(key.getAttribute('aria-expanded')).toBe('false');
    });

    const endSpin = () => {
      const end = new Event('animationend', { bubbles: true });
      Object.assign(end, { animationName: '_ngcontent-x_retry-spin' });
      root.querySelector('.ring')!.dispatchEvent(end);
    };

    it('shows the notice with "Tentar", and nothing running until something is retried', async () => {
      await pcOff();
      expect(label()).toBe('Falha ao Conectar');
      expect(line()!.textContent).toContain('PC Desligado desde 28/10 19:24');
      expect(lineButton()!.textContent?.trim()).toBe('Tentar');
      expect(line()!.querySelector('.run')).toBeNull();
      expect(root.querySelector('.empty')).toBeNull();
      expect(pairApi.hasPcPairingHistory).not.toHaveBeenCalled();

      let release!: () => void;
      store.refresh.mockReturnValueOnce(new Promise<void>((resolve) => (release = resolve)));
      lineButton()!.click();
      await render();
      expect(line()!.querySelector('.run')).not.toBeNull();
      release();
      await render();
      await render();
      expect(line()!.querySelector('.run')).toBeNull();
      expect(store.wake).toHaveBeenCalled();
    });

    it('keeps the keys alive', async () => {
      await pcOff();
      expect(root.querySelector('.tv')!.classList.contains('pc-off')).toBe(true);
      expect(root.querySelector('app-tv-control')!.hasAttribute('inert')).toBe(false);
      expect(byLabel('Mudo').disabled).toBe(false);
      expect(byLabel('Teclado').classList.contains('off')).toBe(false);
      expect(root.querySelector<HTMLButtonElement>('.power')!.disabled).toBe(true);
    });

    it('any key retries once while the ring turns, sends nothing, and the next press waits for the turn to end', async () => {
      await pcOff();
      const ring = root.querySelector('.ring')!;
      byLabel('Mudo').click();
      byLabel('Para cima').click();
      root.querySelector<HTMLButtonElement>('.ok')!.click();
      lineButton()!.click();
      await render();
      expect(store.refresh).toHaveBeenCalledTimes(1);
      expect(ring.classList.contains('spin')).toBe(true);

      // O fim de outra animação (o toque de um ícone, o brilho da borda) não encerra a volta.
      byLabel('Para cima').dispatchEvent(new Event('animationend', { bubbles: true }));
      byLabel('Mudo').click();
      expect(store.refresh).toHaveBeenCalledTimes(1);

      endSpin();
      await render();
      expect(ring.classList.contains('spin')).toBe(false);
      byLabel('Teclado').click();
      await render();
      expect(store.refresh).toHaveBeenCalledTimes(2);
      expect(root.querySelector('app-tv-keyboard')).toBeNull();
      expect(store.sendKey).not.toHaveBeenCalled();
    });

    it('is the same for who only watches: the notice, and the shortcuts retry', async () => {
      TestBed.resetTestingModule();
      store = createFakeTvStore();
      TestBed.configureTestingModule({
        providers: [provideRouter([]), { provide: TvStore, useValue: store }],
      });
      TestBed.inject(SessionState).setUser({
        id: '1',
        email: 'a@b.c',
        displayName: 'Alice',
        role: 'guest',
        permissions: ['module:tv'],
      });
      fixture = TestBed.createComponent(TvPage);
      root = fixture.nativeElement as HTMLElement;
      await pcOff();
      expect(root.querySelector('app-tv-view-only')!.hasAttribute('inert')).toBe(false);
      lineButton()!.click();
      expect(store.refresh).toHaveBeenCalledTimes(1);
    });

    it('shows nothing of this in any other case: not for the agent off without a date, not when all is fine', async () => {
      await render();
      expect(line()).toBeNull();
      expect(root.querySelector('.tv')!.classList.contains('pc-off')).toBe(false);
      expect(root.querySelector('app-tv-control')!.hasAttribute('inert')).toBe(false);

      store.status.set('agent-off');
      store.canSend.set(false);
      store.disabledReason.set(
        'O computador que controla a TV está desligado, então os botões não funcionam agora.',
      );
      await render();
      expect(root.querySelector('.tv')!.classList.contains('pc-off')).toBe(false);
      expect(line()).not.toBeNull();
    });

    it('the state dot of the header is the plain red disc, and stays on top of the dimmed controls', async () => {
      await pcOff();
      const dot = root.querySelector('.head app-status-dot svg')!;
      expect(dot.getAttribute('data-phase')).toBe('pc-off');
      expect(dot.getAttribute('data-color')).toBe('red');
      expect(
        root.querySelector('.head app-status-indicator button')!.hasAttribute('disabled'),
      ).toBe(false);
    });
  });

  describe('reason notice switch', () => {
    const agentOff = async () => {
      store.status.set('agent-off');
      store.canSend.set(false);
      store.disabledReason.set('O computador que controla a TV está desligado.');
      await render();
    };

    it('shows the reason by default', async () => {
      await agentOff();
      expect(line()).not.toBeNull();
    });

    it('hides the reason when the switch is off', async () => {
      TestBed.resetTestingModule();
      store = createFakeTvStore();
      TestBed.configureTestingModule({
        providers: [
          provideRouter([]),
          { provide: TvStore, useValue: store },
          { provide: TvApi, useValue: pairApi },
          {
            provide: FULL_WIDTH_NOTICES,
            useValue: { ...DEFAULT_FULL_WIDTH_NOTICES, tvReasonRow: false },
          },
        ],
      });
      TestBed.inject(SessionState).setUser({
        id: 'tv-page-user',
        email: 'tv@example.com',
        displayName: 'TV',
      });
      fixture = TestBed.createComponent(TvPage);
      root = fixture.nativeElement as HTMLElement;
      await agentOff();
      expect(line()).toBeNull();
    });
  });

  describe('state not sure yet', () => {
    it('keeps the remote enabled and the dot green while the state is unknown', async () => {
      store.status.set('loading');
      store.canSend.set(true);
      store.disabledReason.set(null);
      await render();
      expect(line()).toBeNull();
      expect(root.querySelector('.head app-status-dot svg')!.getAttribute('data-phase')).toBe(
        'connecting',
      );
      expect(byLabel('Mudo').disabled).toBe(false);
    });

    it('a read with no answer offers "Tentar" while the buttons stay on', async () => {
      store.status.set('unresponsive');
      store.canSend.set(true);
      store.disabledReason.set('O controle não recebeu resposta. Tente de novo.');
      await render();
      expect(label()).toBe('TV sem Resposta');
      expect(lineButton()?.textContent?.trim()).toBe('Tentar');
      expect(byLabel('Mudo').disabled).toBe(false);
    });

    it('says only for the screen reader that it is loading, and only while the store says so', async () => {
      expect(root.querySelector('.ui-visually-hidden[role="status"]')?.textContent?.trim()).toBe(
        '',
      );
      store.loading.set(true);
      await render();
      expect(root.querySelector('.ui-visually-hidden[role="status"]')?.textContent?.trim()).toBe(
        'Carregando o controle…',
      );
    });
  });

  describe('scheduled power off', () => {
    const schedule = {
      id: 'a',
      dueAtUtc: '2026-10-30T23:40:00Z',
      timeZone: 'UTC',
      status: 'pending' as const,
      result: null,
      reason: null,
      version: 1,
    };

    it('puts a discreet clock on the power button only while there is a schedule, and says so in its name', async () => {
      expect(root.querySelector('.power .scheduled')).toBeNull();
      expect(byLabel('Desligar a TV')).not.toBeNull();
      store.powerSchedule.set(schedule);
      await render();
      expect(root.querySelector('.power .scheduled')).not.toBeNull();
      expect(byLabel('Desligar a TV, há desligamento agendado')).not.toBeNull();
      // O tempo que falta fica só dentro da folha: o cabeçalho não escreve hora nenhuma.
      expect(root.querySelector('.power')!.textContent?.trim()).toBe('');
      store.powerSchedule.set({ ...schedule, status: 'completed' });
      await render();
      expect(root.querySelector('.power .scheduled')).toBeNull();
    });
  });

  describe('title centered whatever sits beside it', () => {
    it('counts the buttons of the fuller side, so the two side columns stay equal and the name stays in the middle', async () => {
      const head = root.querySelector<HTMLElement>('.head')!;
      expect(head.style.getPropertyValue('--items')).toBe('2');
    });

    it('keeps the arrow of the TV picker out of the text: the arrow is inside the label but beside the text, never in its flow', async () => {
      store.tvs.set([
        makeTv('a', { isDefault: true, name: 'Sala' }),
        makeTv('b', { name: 'Quarto' }),
      ]);
      await render();
      const label = root.querySelector('h1 .label')!;
      expect(label.querySelector('.title-text')).not.toBeNull();
      expect(label.querySelector('.chevron')).not.toBeNull();
      // A seta é a única coisa fora do texto, e quem a solta do fluxo é o CSS da página (posição absoluta).
      expect([...label.children].map((el) => el.className.split(' ')[0])).toEqual([
        'title-text',
        'chevron',
      ]);
    });
  });

  describe('suggested shortcuts', () => {
    const tapSuggestion = async (name: string) => {
      root.querySelector<HTMLButtonElement>(`.shortcut.suggestion[aria-label="${name}"]`)!.click();
      await render();
    };

    beforeEach(async () => {
      // A faixa só é medida depois de desenhada, e o jsdom não faz layout: a medida vem do dublê, e a tela nasce de novo.
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(358);
      fixture.destroy();
      TestBed.resetTestingModule();
      store = createFakeTvStore();
      // A TV informou estes apps, nenhum no controle: as sugestões saem daqui.
      store.shortcuts.set([
        makeShortcut(1, { package: 'com.exemplo.radio', tvLabel: 'Rádio', enabled: false }),
        makeShortcut(2, { package: 'com.netflix.ninja', tvLabel: 'Netflix', enabled: false }),
        makeShortcut(3, {
          package: 'com.google.android.youtube.tv',
          tvLabel: 'YouTube',
          enabled: false,
        }),
        makeShortcut(4, { package: 'com.wbd.stream', tvLabel: 'Max', enabled: false }),
      ]);
      TestBed.configureTestingModule({
        providers: [provideRouter([]), { provide: TvStore, useValue: store }],
      });
      TestBed.inject(SessionState).setUser({
        id: 'tv-page-user',
        email: 'tv@example.com',
        displayName: 'TV',
      });
      fixture = TestBed.createComponent(TvPage);
      root = fixture.nativeElement;
      await render();
    });

    afterEach(() => vi.restoreAllMocks());

    it('a tap opens the panel of that suggestion, which Remover closes and remembers', async () => {
      await tapSuggestion('Sugestão: Netflix');
      expect(root.querySelector('app-tv-panel h2')?.textContent).toBe('Netflix');
      expect(root.querySelector('app-tv-suggestion')).not.toBeNull();

      [...root.querySelectorAll<HTMLButtonElement>('app-tv-suggestion button')]
        .find((b) => b.textContent?.trim() === 'Remover sugestão')!
        .click();
      await render();
      expect(root.querySelector('app-tv-panel')).toBeNull();
      expect(root.querySelector('.shortcut.suggestion[aria-label="Sugestão: Netflix"]')).toBeNull();
      expect(TestBed.inject(TvPrefs).dismissedSuggestions()).toEqual(['com.netflix.ninja']);
    });

    it('offers the installed apps, well-known brands first', () => {
      const offered = [...root.querySelectorAll('.shortcut.suggestion')].map((el) =>
        el.getAttribute('aria-label'),
      );
      expect(offered).toEqual([
        'Sugestão: YouTube',
        'Sugestão: Netflix',
        'Sugestão: Max',
        'Sugestão: Rádio',
      ]);
    });

    it('choosing another app closes the suggestion first and then opens the picker, one modal at a time', async () => {
      await tapSuggestion('Sugestão: YouTube');
      [...root.querySelectorAll<HTMLButtonElement>('app-tv-suggestion button')]
        .find((b) => b.textContent?.trim() === 'Escolher outro app')!
        .click();
      await render();
      await render();
      expect(root.querySelector('app-tv-suggestion')).toBeNull();
      expect(dialogs()).toHaveLength(1);
      expect(root.querySelector('app-tv-panel h2')?.textContent).toBe('Apps da TV');
      expect(root.querySelector('app-tv-apps-modal')).not.toBeNull();
      const names = [...root.querySelectorAll('app-tv-apps-modal .row .name')].map((el) =>
        el.textContent?.trim(),
      );
      expect(names).toContain('Max');
      root
        .querySelector<HTMLInputElement>('app-tv-apps-modal input[aria-label="Mostrar Max"]')!
        .click();
      await render();
      await render();
      expect(store.setShortcutEnabled).toHaveBeenCalledWith('s4', true);
      // O modal fica aberto: dá para ocultar e mostrar outros apps seguidos; quem fecha é o botão do painel.
      expect(root.querySelector('app-tv-apps-modal')).not.toBeNull();
    });

    it('shows a failure above the suggestion, as for any panel', async () => {
      await tapSuggestion('Sugestão: Max');
      store.notice.set({ kind: 'error', text: 'Falhou.' });
      await render();
      expect(label()).toBe('Toque de Novo');
    });
  });

  describe('floating panels', () => {
    it('start closed', () => {
      expect(dialogs()).toHaveLength(0);
    });

    it('the Apps row of the menu opens the Apps panel, which Fechar closes, giving the focus back to the three dots', async () => {
      const dots = menuButton();
      dots.focus();
      await openApps();
      expect(dialogs()).toHaveLength(1);
      expect(dialogs()[0].hasAttribute('open')).toBe(true);
      expect(root.querySelector('app-tv-panel h2')?.textContent).toBe('Apps da TV');
      expect(root.querySelector('app-tv-apps-modal')).not.toBeNull();
      expect(root.querySelector('app-tv-menu')).toBeNull();

      root.querySelector<HTMLButtonElement>('app-tv-panel .x')!.click();
      await render();
      expect(dialogs()).toHaveLength(0);
      expect(document.activeElement).toBe(dots);
    });

    it('the Mais botões row of the menu opens the panel with the keys left off the main screen', async () => {
      menuButton().click();
      await render();
      menuRow('Mais botões').click();
      await render();
      await render();
      expect(dialogs()).toHaveLength(1);
      expect(root.querySelector('app-tv-panel h2')?.textContent).toBe('Mais botões');
      expect(root.querySelector('app-tv-more-keys')).not.toBeNull();
      expect(root.querySelector('app-tv-menu')).toBeNull();
      root.querySelector<HTMLButtonElement>('app-tv-panel .x')!.click();
      await render();
      expect(dialogs()).toHaveLength(0);
    });

    describe('the Teclado bar', () => {
      const bar = () => root.querySelector<HTMLElement>('app-tv-keyboard');
      const field = () => bar()!.querySelector('input')!;
      const press = (target: Element) => {
        const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
        target.dispatchEvent(event);
        return event.defaultPrevented;
      };

      it('has the focus in the field when the handler of the tap returns, with nothing awaited', () => {
        byLabel('Teclado').click();
        expect(bar()).not.toBeNull();
        expect(document.activeElement).toBe(field());
      });

      it('leaves the remote alive: a key goes to the TV, the bar stays and the field keeps the focus', async () => {
        byLabel('Teclado').click();
        await render();
        expect(root.querySelector('.tv')!.closest('[inert]')).toBeNull();
        expect(root.querySelector('app-tv-control')!.closest('[inert]')).toBeNull();
        expect(dialogs()).toHaveLength(0);
        for (const [name, key] of [
          ['Para cima', 'UP'],
          ['Voltar', 'BACK'],
          ['Aumentar o volume', 'VOLUME_UP'],
        ]) {
          expect(press(byLabel(name))).toBe(true);
          byLabel(name).click();
          expect(store.sendKey).toHaveBeenLastCalledWith(key);
        }
        await render();
        expect(document.activeElement).toBe(field());
      });

      it('does not touch the press of a key when the field does not have the focus', async () => {
        expect(press(byLabel('Mudo'))).toBe(false);
        byLabel('Teclado').click();
        await render();
        field().blur();
        expect(press(byLabel('Mudo'))).toBe(false);
      });

      it('comes before the remote in the document, and what it covers takes no focus', async () => {
        byLabel('Teclado').click();
        await render();
        const order = bar()!.compareDocumentPosition(root.querySelector('.tv')!);
        expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(root.querySelector('header')!.hasAttribute('inert')).toBe(true);
        bar()!.querySelector<HTMLButtonElement>('button[aria-label="Fechar"]')!.click();
        await render();
        expect(root.querySelector('header')!.hasAttribute('inert')).toBe(false);
      });

      it.each(['Fechar', 'Esc'])(
        '%s closes it and gives the focus back to the key',
        async (way) => {
          const key = byLabel('Teclado');
          key.click();
          await render();
          if (way === 'Esc') {
            field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          } else bar()!.querySelector<HTMLButtonElement>('button[aria-label="Fechar"]')!.click();
          await render();
          expect(bar()).toBeNull();
          expect(document.activeElement).toBe(key);
        },
      );

      it('another tap on the key brings the focus back to the field, with the text there', async () => {
        const key = byLabel('Teclado');
        key.click();
        await render();
        const before = field();
        before.value = 'bat';
        before.blur();
        key.click();
        expect(document.activeElement).toBe(before);
        expect(before.value).toBe('bat');
      });

      it('a text that fails raises no notice, and a key that fails still does', async () => {
        store.sendText.mockResolvedValue({
          kind: 'timeout',
          message: 'O texto falhou.',
          retryAfterSeconds: null,
          help: 'timeout',
        });
        byLabel('Teclado').click();
        await render();
        field().value = 'bat';
        field().dispatchEvent(new Event('input'));
        await render();
        expect(line()).toBeNull();
        store.notice.set({ kind: 'error', text: 'A tecla falhou.' });
        await render();
        expect(line()?.textContent).toContain('A tecla falhou.');
      });
    });

    it('Esc closes the open panel', async () => {
      await openApps();
      dialogs()[0].dispatchEvent(new Event('cancel', { cancelable: true }));
      await render();
      expect(dialogs()).toHaveLength(0);
    });

    describe('with the exit animation on', () => {
      const tick = async (ms = 0) => {
        fixture.detectChanges();
        await vi.advanceTimersByTimeAsync(ms);
        fixture.detectChanges();
      };

      beforeEach(() => {
        // O jsdom não tem `matchMedia`: com ele dizendo "movimento permitido" o painel espera a saída (até 300 ms).
        Object.defineProperty(window, 'matchMedia', {
          value: () => ({ matches: false }),
          configurable: true,
        });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      });

      afterEach(() => {
        vi.useRealTimers();
        Reflect.deleteProperty(window, 'matchMedia');
      });

      it('closing the panel lets it finish its exit before it leaves the screen', async () => {
        menuButton().click();
        await tick();
        menuRow('Apps da TV').click();
        // O menu termina a saída antes de o painel dos apps abrir: nunca dois modais ao mesmo tempo.
        await tick();
        expect(dialogs()).toHaveLength(1);
        expect(dialogs()[0].classList.contains('leaving')).toBe(true);
        await tick(300);
        await tick();
        expect(root.querySelector('app-tv-menu')).toBeNull();
        expect(dialogs()).toHaveLength(1);
        expect(root.querySelector('app-tv-apps-modal')).not.toBeNull();
        root.querySelector<HTMLButtonElement>('app-tv-panel .x')!.click();
        await tick();
        // A saída está rolando: o painel ainda está na tela, marcado como saindo.
        expect(dialogs()).toHaveLength(1);
        expect(dialogs()[0].classList.contains('leaving')).toBe(true);

        await tick(300);
        expect(dialogs()).toHaveLength(0);
      });

      describe('an action of the menu that runs on the TV', () => {
        const withSettings = [
          'tv.remote',
          'tv.kind.android',
          'tv.adb',
          'tv.settings.open.v1',
          'tv.key.INPUT',
        ];

        beforeEach(async () => {
          TestBed.inject(TvSelection).setTvs([
            makeTv('tcl', { isDefault: true, capabilities: withSettings }),
          ]);
          fixture.detectChanges();
        });

        it('only runs when the menu has finished leaving, never at the tap', async () => {
          menuButton().click();
          await tick();
          menuRow('Wi-Fi da TV').click();
          await tick();
          // A saída está rolando: o menu ainda está na tela e nada foi pedido à TV.
          expect(dialogs()).toHaveLength(1);
          expect(dialogs()[0].classList.contains('leaving')).toBe(true);
          expect(store.openSettings).not.toHaveBeenCalled();

          await tick(300);
          await tick();
          expect(root.querySelector('app-tv-menu')).toBeNull();
          expect(store.openSettings).toHaveBeenCalledTimes(1);
          expect(store.openSettings).toHaveBeenCalledWith('WIFI');
        });

        it('a permission lost while the menu leaves cancels the action: the admin without control runs nothing', async () => {
          menuButton().click();
          await tick();
          menuRow('Wi-Fi da TV').click();
          await tick();
          expect(store.openSettings).not.toHaveBeenCalled();

          // Segue com o menu (pode abrir apps), mas perdeu o controle durante a saída.
          const user = TestBed.inject(SessionState).user()!;
          TestBed.inject(SessionState).setUser({
            ...user,
            role: 'guest',
            permissions: ['module:tv', 'tv:launch'],
          });
          await tick(300);
          await tick();
          expect(root.querySelector('app-tv-menu')).toBeNull();
          expect(store.openSettings).not.toHaveBeenCalled();
        });

        it('a panel is not opened either when the permission goes away during the exit', async () => {
          menuButton().click();
          await tick();
          menuRow('Personalizar').click();
          await tick();
          const user = TestBed.inject(SessionState).user()!;
          TestBed.inject(SessionState).setUser({
            ...user,
            role: 'guest',
            permissions: ['module:tv', 'tv:launch'],
          });
          await tick(300);
          await tick();
          await tick(300);
          expect(customizeSheet()).toBeNull();
          expect(root.querySelector('app-tv-customize-sheet')).toBeNull();
        });

        it('a choice left behind by a menu that vanished never fires at a later close', async () => {
          menuButton().click();
          await tick();
          menuRow('Wi-Fi da TV').click();
          await tick();
          expect(store.openSettings).not.toHaveBeenCalled();

          // A conta perde o menu no meio da saída: ele some sem emitir `closed`.
          const user = TestBed.inject(SessionState).user()!;
          TestBed.inject(SessionState).setUser({
            ...user,
            role: 'guest',
            permissions: ['module:tv'],
          });
          await tick(300);
          await tick();
          expect(root.querySelector('app-tv-menu')).toBeNull();
          expect(store.openSettings).not.toHaveBeenCalled();

          // A conta volta, o menu abre de novo e é fechado por Esc: nada do toque antigo acontece.
          TestBed.inject(SessionState).setUser(user);
          await tick();
          menuButton().click();
          await tick();
          dialogs()[0].dispatchEvent(new Event('cancel', { cancelable: true }));
          await tick(300);
          await tick();
          expect(root.querySelector('app-tv-menu')).toBeNull();
          expect(store.openSettings).not.toHaveBeenCalled();
        });
      });
    });
  });

  describe('power', () => {
    const sheetButton = (name: string) =>
      [...root.querySelectorAll<HTMLButtonElement>('app-power-sheet button')].find(
        (b) => b.textContent?.trim() === name,
      )!;

    it('opens the sheet and only asks after the confirmation', async () => {
      expect(root.querySelector('app-power-sheet')).toBeNull();
      byLabel('Desligar a TV').click();
      await render();
      expect(root.querySelector('app-power-sheet')).not.toBeNull();
      expect(root.querySelector('app-power-sheet dialog')?.getAttribute('aria-label')).toBe(
        'Desligar a TV',
      );
      expect(store.powerOff).not.toHaveBeenCalled();

      sheetButton('Desligar').click();
      await render();
      expect(store.powerOff).toHaveBeenCalledTimes(1);
      expect(root.querySelector('app-power-sheet')).toBeNull();
    });

    it('Esc closes the modal and sends nothing', async () => {
      byLabel('Desligar a TV').click();
      await render();
      root
        .querySelector('app-power-sheet dialog')!
        .dispatchEvent(new Event('cancel', { cancelable: true }));
      await render();
      expect(root.querySelector('app-power-sheet')).toBeNull();
      expect(store.powerOff).not.toHaveBeenCalled();
    });
  });

  describe('menu', () => {
    const openMenu = async () => {
      menuButton().click();
      await render();
    };

    it('shows "Para todos" and "Gerenciar TVs" to the owner only, never to a guest', async () => {
      await openMenu();
      expect(root.querySelector('app-tv-menu')?.textContent).toContain('Para todos');
      expect(root.querySelector('app-tv-menu')?.textContent).toContain('Gerenciar TVs');
      const user = TestBed.inject(SessionState).user()!;
      TestBed.inject(SessionState).setUser({
        ...user,
        role: 'guest',
        permissions: ['module:tv', 'tv:control', 'tv:launch'],
      });
      await render();
      const menu = root.querySelector('app-tv-menu');
      if (!menu) {
        menuButton().click();
        await render();
      }
      const text = root.querySelector('app-tv-menu')?.textContent ?? '';
      expect(root.querySelector('app-tv-menu')).not.toBeNull();
      expect(text).not.toContain('Para todos');
      expect(text).not.toContain('Gerenciar TVs');
    });

    it('offers TV Livre only to the owner when the selected TV declares the capability', async () => {
      const selection = TestBed.inject(TvSelection);
      selection.setTvs([
        makeTv('tcl', { isDefault: true, capabilities: ['tv.remote', 'tv.livre.v1'] }),
      ]);
      await openMenu();
      expect(root.querySelector('app-tv-menu a[href="/tv/livre"]')?.textContent).toContain(
        'TV Livre',
      );
      selection.setTvs([makeTv('outra', { isDefault: true })]);
      await render();
      expect(root.querySelector('app-tv-menu a[href="/tv/livre"]')).toBeNull();
    });

    describe('actions on the TV itself', () => {
      const withSettings = [
        'tv.remote',
        'tv.kind.android',
        'tv.adb',
        'tv.settings.open.v1',
        'tv.key.INPUT',
      ];

      it('opens the network screen only after the tap, with the menu already closed', async () => {
        TestBed.inject(TvSelection).setTvs([
          makeTv('tcl', { isDefault: true, capabilities: withSettings }),
        ]);
        await render();
        expect(store.openSettings).not.toHaveBeenCalled();
        await chooseOnTv('Wi-Fi da TV');
        expect(store.openSettings).toHaveBeenCalledTimes(1);
        expect(store.openSettings).toHaveBeenCalledWith('WIFI');
        expect(root.querySelector('app-tv-menu')).toBeNull();
      });

      it('opens the settings screen and the inputs of the TV from the keys of the remote', async () => {
        TestBed.inject(TvSelection).setTvs([
          makeTv('tcl', { isDefault: true, capabilities: withSettings }),
        ]);
        await render();
        root.querySelector<HTMLButtonElement>('.round.settings')!.click();
        expect(store.openSettings).toHaveBeenLastCalledWith('SETTINGS');
        root.querySelector<HTMLButtonElement>('app-tv-input-button button')!.click();
        expect(store.sendKey).toHaveBeenCalledWith('INPUT');
        expect(store.openSettings).toHaveBeenCalledTimes(1);
      });

      it('opens the sheet of the inputs where the agent reads them', async () => {
        const list = vi.spyOn(TestBed.inject(TvInputs), 'list').mockResolvedValue({
          inputs: [{ id: 'HW1', kind: 'hdmi', number: 1, name: null }],
          current: null,
        });
        const select = vi.spyOn(TestBed.inject(TvInputs), 'select').mockResolvedValue();
        TestBed.inject(TvSelection).setTvs([
          makeTv('tcl', { isDefault: true, capabilities: [...withSettings, 'tv.inputs.v1'] }),
        ]);
        await render();
        const button = root.querySelector<HTMLButtonElement>(
          '.aux-row app-tv-input-button button',
        )!;
        expect(button.textContent?.trim()).toBe('Entradas');
        button.click();
        await render();
        const sheet = () => root.querySelector('app-tv-input-sheet');
        expect(sheet()?.textContent).toContain('HDMI 1');
        expect(root.querySelector('app-tv-panel h2')?.textContent).toBe('Entradas da TV');
        sheet()!.querySelector<HTMLButtonElement>('.ui-row')!.click();
        await render();
        await render();
        expect(select).toHaveBeenCalledWith('HW1');
        expect(sheet()).toBeNull();

        button.click();
        await render();
        expect(sheet()).not.toBeNull();
        expect(list).toHaveBeenCalledTimes(2);
        expect(store.sendKey).not.toHaveBeenCalled();
      });

      it('keeps the key for an older agent, and the button says that it opens the menu of the TV', async () => {
        TestBed.inject(TvSelection).setTvs([
          makeTv('tcl', { isDefault: true, capabilities: withSettings }),
        ]);
        await render();
        const button = root.querySelector<HTMLButtonElement>('app-tv-input-button button')!;
        expect(button.textContent?.trim()).toBe('Entradas');
        expect(button.getAttribute('aria-label')).toBe('Entradas: abrir o menu da TV');
        expect(button.title).toBe('Entradas: abrir o menu da TV');
        button.click();
        await render();
        expect(store.sendKey).toHaveBeenCalledWith('INPUT');
        expect(root.querySelector('app-tv-input-sheet')).toBeNull();
      });

      it('leaves the network and settings rows out for a TV whose agent does not declare them', async () => {
        TestBed.inject(TvSelection).setTvs([
          makeTv('samsung', {
            isDefault: true,
            kind: 'samsung',
            capabilities: ['tv.remote', 'tv.kind.samsung'],
          }),
        ]);
        await openMenu();
        const titles = [
          ...root.querySelectorAll('app-tv-menu .ui-row-title, app-tv-menu .tile'),
        ].map((title) => title.textContent?.trim());
        expect(titles).not.toContain('Wi-Fi da TV');
        expect(titles).not.toContain('Configurações da TV');
        // Sem a tecla `INPUT` declarada, nem Entradas.
        expect(titles).not.toContain('Entradas');
        // Os dois guias moram atrás da linha Ajuda, que abre a folha; nada de rolar atrás deles no menu.
        expect(titles).toContain('Ajuda');
        expect(root.querySelector('app-tv-menu a[href="/tv/internet"]')).toBeNull();
      });
    });

    it('starts closed and opens as a panel named "Mais opções", with the same gestures as the other panels', async () => {
      expect(root.querySelector('app-tv-menu')).toBeNull();
      await openMenu();
      expect(root.querySelector('app-tv-panel h2')?.textContent).toBe('Mais opções');
      expect(root.querySelector('app-tv-panel .grab')).not.toBeNull();
      expect(
        [...root.querySelectorAll('app-tv-menu .ui-row-title, app-tv-menu .tile span')].map((el) =>
          el.textContent?.trim(),
        ),
      ).toEqual([
        'Apps da TV',
        'Mais botões',
        'Personalizar',
        'Limpar',
        'Gerenciar TVs',
        'Conectar nova TV',
        'Ajuda',
      ]);
    });

    it('opens the help sheet from its row, with the guides of the account, one modal at a time', async () => {
      const dots = menuButton();
      dots.focus();
      await openMenu();
      menuRow('Ajuda').click();
      await render();
      await render();
      expect(root.querySelector('app-tv-menu')).toBeNull();
      expect(dialogs()).toHaveLength(1);
      expect(root.querySelector('app-tv-panel h2')?.textContent).toBe('Ajuda');
      expect(
        [...root.querySelectorAll('app-tv-help .ui-row-title')].map((el) => el.textContent?.trim()),
      ).toEqual(['Se a internet cair', 'Ajuda para Configurar']);
      expect(root.querySelector('app-tv-help a[href="/tv/internet"]')).not.toBeNull();
      expect(root.querySelector('app-tv-help a[href="/tv/configurar"]')).not.toBeNull();
      root.querySelector<HTMLButtonElement>('app-tv-panel .x')!.click();
      await render();
      expect(dialogs()).toHaveLength(0);
      expect(document.activeElement).toBe(dots);
    });

    describe('cleaning the TV', () => {
      const sheet = () => root.querySelector('app-tv-cleanup-sheet dialog');
      const sheetButton = (name: string) =>
        [...root.querySelectorAll<HTMLButtonElement>('app-tv-cleanup-sheet button')].find(
          (b) => b.textContent?.trim() === name,
        )!;

      it('opens the confirmation only after the menu left, and asks for nothing before the confirmation', async () => {
        await chooseOnTv('Limpar');
        expect(root.querySelector('app-tv-menu')).toBeNull();
        expect(sheet()?.hasAttribute('open')).toBe(true);
        expect(root.querySelector('app-tv-cleanup-sheet h2')?.textContent).toBe('Limpar a TV?');
        expect(store.cleanup).not.toHaveBeenCalled();
        sheetButton('Limpar').click();
        await render();
        expect(store.cleanup).toHaveBeenCalledTimes(1);
        expect(sheet()).toBeNull();
      });

      it('Cancelar asks for nothing and gives the focus back to the three dots', async () => {
        const dots = menuButton();
        dots.focus();
        await chooseOnTv('Limpar');
        sheetButton('Cancelar').click();
        await render();
        await render();
        expect(sheet()).toBeNull();
        expect(store.cleanup).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(dots);
      });

      it('does not open with the agent out of reach: the row is dimmed and the menu stays', async () => {
        store.canSend.set(false);
        await render();
        menuButton().click();
        await render();
        menuRow('Limpar').click();
        await render();
        expect(root.querySelector('app-tv-menu')).not.toBeNull();
        expect(sheet()).toBeNull();
      });

      it('is not in the Apps panel any more', async () => {
        await openApps();
        expect(root.querySelector('app-tv-apps-modal .clean')).toBeNull();
        expect(root.querySelector('app-tv-apps-modal [aria-label="Limpar a TV"]')).toBeNull();
      });
    });

    it('closes with Esc and with its own close button, and gives the focus back to the three dots', async () => {
      const dots = menuButton();
      for (const close of [
        () => dialogs()[0].dispatchEvent(new Event('cancel', { cancelable: true })),
        () => root.querySelector<HTMLButtonElement>('app-tv-panel .x')!.click(),
      ]) {
        dots.focus();
        await openMenu();
        close();
        await render();
        expect(dialogs()).toHaveLength(0);
        expect(document.activeElement).toBe(dots);
      }
    });

    it('opens Personalizar from its row, one modal at a time, and the focus comes back to the three dots', async () => {
      const dots = menuButton();
      dots.focus();
      await openMenu();
      menuRow('Personalizar').click();
      await render();
      await render();
      expect(root.querySelector('app-tv-menu')).toBeNull();
      expect(customizeSheet()).not.toBeNull();
      root.querySelector<HTMLButtonElement>('app-tv-customize-sheet .footer .primary')!.click();
      await render();
      await render();
      expect(customizeSheet()).toBeNull();
      expect(document.activeElement).toBe(dots);
    });

    it('is there even without the agent, because nothing in it sends a command', async () => {
      store.canSend.set(false);
      await render();
      expect(menuButton().disabled).toBe(false);
      await openApps();
      expect(dialogs()).toHaveLength(1);
      expect(root.querySelector('app-tv-panel h2')?.textContent).toBe('Apps da TV');
    });
  });

  describe('name and Personalizar', () => {
    it('shows the nickname the owner chose, trimmed, in place of "TV"', async () => {
      TestBed.inject(TvPrefs).set({ name: '  Sala de estar ' });
      await render();
      expect(root.querySelector('h1')?.textContent?.trim()).toBe('Sala de estar');
    });

    it.each([
      ['TV', 'short'],
      ['Sala 1', 'short'],
      ['Sala de TV', 'medium'],
      ['Quarto 12', 'medium'],
      ['Sala de estar', 'long'],
      ['Casa da praia - sala', 'long'],
    ])(
      'sets the size class of "%s" to %s, so the long names shrink instead of being cut',
      async (name, size) => {
        TestBed.inject(TvPrefs).set({ name });
        await render();
        expect(root.querySelector('.name')?.getAttribute('data-size')).toBe(size);
      },
    );

    it('falls back to "TV" when the nickname is empty', async () => {
      TestBed.inject(TvPrefs).set({ name: 'Sala' });
      await render();
      TestBed.inject(TvPrefs).set({ name: '   ' });
      await render();
      expect(root.querySelector('h1')?.textContent?.trim()).toBe('TV');
    });

    it('names the title button after the nickname and what the touch does', async () => {
      expect(titleButton().getAttribute('aria-label')).toBe('TV, personalizar');
      expect(titleButton().getAttribute('aria-haspopup')).toBe('dialog');
      TestBed.inject(TvPrefs).set({ name: 'Quarto' });
      await render();
      expect(titleButton().getAttribute('aria-label')).toBe('Quarto, personalizar');
      // O texto visível é só o nome: o que o toque faz vai no nome acessível.
      expect(titleButton().textContent?.trim()).toBe('Quarto');
    });

    it('opens the sheet on the title, which has no name field: renaming is in the TV picker', async () => {
      expect(customizeSheet()).toBeNull();
      titleButton().click();
      await render();
      expect(customizeSheet()?.hasAttribute('open')).toBe(true);
      expect(root.querySelector('app-tv-customize-sheet h2')?.textContent).toBe('Personalizar');
      expect(root.querySelector('app-tv-customize-sheet input#tv-custom-name')).toBeNull();
    });

    it('closes with Concluir and gives the focus back to the title', async () => {
      titleButton().focus();
      titleButton().click();
      await render();
      const done = [
        ...root.querySelectorAll<HTMLButtonElement>('app-tv-customize-sheet button'),
      ].find((b) => b.textContent?.trim() === 'Concluir')!;
      done.click();
      await render();
      expect(customizeSheet()).toBeNull();
      expect(document.activeElement).toBe(titleButton());
    });

    it('Esc closes it too, and the nickname stays', async () => {
      TestBed.inject(TvPrefs).set({ name: 'Sala' });
      titleButton().click();
      await render();
      customizeSheet()!.dispatchEvent(new Event('cancel', { cancelable: true }));
      await render();
      expect(customizeSheet()).toBeNull();
      expect(root.querySelector('h1')?.textContent?.trim()).toBe('Sala');
    });

    it('keeps failures of the remote off the line while the sheet is open', async () => {
      titleButton().click();
      await render();
      store.notice.set({ kind: 'error', text: 'Falhou.' });
      await render();
      expect(line()).toBeNull();
    });

    it('the controls behind the sheet follow the choices at once', async () => {
      titleButton().click();
      await render();
      const choice = (label: string) =>
        [...root.querySelectorAll<HTMLButtonElement>('app-tv-customize-sheet .choice')].find(
          (b) => b.textContent?.trim() === label,
        )!;
      choice('Grande').click();
      await render();
      expect(
        root
          .querySelector<HTMLElement>('app-tv-control .remote')!
          .style.getPropertyValue('--key-scale'),
      ).toBe('1.15');
    });
  });

  describe('several TVs', () => {
    const CASA = makeTv('casa', { name: 'Casa', isDefault: true });
    const AMIGO = makeTv('amigo', { name: 'Raphael', kind: 'samsung' });
    const showTvs = async (list = [CASA, AMIGO]) => {
      store.tvs.set(list);
      const selection = TestBed.inject(TvSelection);
      selection.setTvs(list);
      // O store de mentira troca a TV dele; a escolha de verdade (nome, preferências) é a do TvSelection.
      store.selectTv.mockImplementation((id) => selection.select(id));
      await render();
    };
    const switchSheet = () => root.querySelector<HTMLElement>('app-tv-switcher');
    const rows = () => [
      ...root.querySelectorAll<HTMLButtonElement>('app-tv-switcher button.ui-row'),
    ];

    afterEach(() => localStorage.clear());

    it('with a single TV the name is exactly what it always was: no arrow, and it opens Personalizar', async () => {
      await showTvs([CASA]);
      expect(root.querySelector('h1 .chevron')).toBeNull();
      expect(titleButton().getAttribute('aria-label')).toBe('TV, personalizar');
      titleButton().click();
      await render();
      expect(customizeSheet()).not.toBeNull();
      expect(switchSheet()).toBeNull();
    });

    it('with two TVs the name becomes the selector: the name of the TV, a discreet arrow and a name that says what it does', async () => {
      await showTvs();
      expect(root.querySelector('h1')?.textContent?.trim()).toBe('Casa');
      expect(titleButton().classList.contains('switcher')).toBe(true);
      expect(titleButton().querySelector('.chevron')).not.toBeNull();
      expect(titleButton().getAttribute('aria-label')).toBe('Casa, trocar de TV');
      expect(titleButton().getAttribute('aria-haspopup')).toBe('dialog');
    });

    it('opens a sheet that lists the TVs, with the one in use marked, and leaves Personalizar to the menu', async () => {
      await showTvs();
      titleButton().click();
      await render();
      expect(customizeSheet()).toBeNull();
      expect(switchSheet()).not.toBeNull();
      expect(root.querySelector('app-tv-panel h2')?.textContent?.trim()).toBe('Escolher a TV');
      expect(rows().map((row) => row.querySelector('.ui-row-title')?.textContent?.trim())).toEqual([
        'Casa',
        'Raphael',
      ]);
      expect(rows().map((row) => row.getAttribute('aria-current'))).toEqual(['true', null]);
    });

    it('switches to the TV that was touched and closes the sheet', async () => {
      await showTvs();
      titleButton().click();
      await render();
      rows()[1].click();
      await render();
      expect(store.selectTv).toHaveBeenCalledWith('amigo');
      expect(switchSheet()).toBeNull();
      expect(root.querySelector('h1')?.textContent?.trim()).toBe('Raphael');
    });

    it('gives the name back to the person: a nickname wins over the name of the TV', async () => {
      await showTvs();
      TestBed.inject(TvPrefs).set({ name: 'Sala' });
      await render();
      expect(root.querySelector('h1')?.textContent?.trim()).toBe('Sala');
      expect(titleButton().getAttribute('aria-label')).toBe('Sala, trocar de TV');
    });

    it('closes the sheet if the account stops having more than one TV', async () => {
      await showTvs();
      titleButton().click();
      await render();
      expect(switchSheet()).not.toBeNull();
      await showTvs([CASA]);
      expect(switchSheet()).toBeNull();
      expect(root.querySelector('h1 .chevron')).toBeNull();
    });

    describe('connecting a new TV', () => {
      const addFlow = () => root.querySelector<HTMLElement>('app-tv-add-flow');
      const addButton = () =>
        root.querySelector<HTMLButtonElement>('app-tv-switcher button.ui-btn.add')!;
      const openAddFlow = async () => {
        await showTvs();
        titleButton().click();
        await render();
        addButton().click();
        await render();
        await render();
      };
      const becomeGuest = () => {
        const user = TestBed.inject(SessionState).user()!;
        TestBed.inject(SessionState).setUser({ ...user, role: 'guest' });
      };

      it('lets an owner with a single TV connect the second one from the menu', async () => {
        await showTvs([CASA]);
        expect(root.querySelector('h1 .chevron')).toBeNull();
        menuButton().click();
        await render();
        menuRow('Conectar nova TV').click();
        await render();
        await render();
        expect(addFlow()).not.toBeNull();
        expect(dialogs()).toHaveLength(1);
        expect(root.querySelector('app-tv-panel h2')?.textContent?.trim()).toBe('Conectar nova TV');

        root.querySelector<HTMLButtonElement>('app-tv-panel button[aria-label="Fechar"]')?.click();
        await render();
        await render();
        await showTvs([CASA, AMIGO]);
        expect(root.querySelector('h1 .chevron')).not.toBeNull();
      });

      it('opens the add flow for a guest without a PC of its own, from the menu', async () => {
        await showTvs([CASA]);
        becomeGuest();
        await render();
        await render();
        menuButton().click();
        await render();
        menuRow('Conectar nova TV').click();
        await render();
        await render();
        expect(addFlow()).not.toBeNull();
      });

      it('closes the add flow when another account takes the session', async () => {
        await openAddFlow();
        const user = TestBed.inject(SessionState).user()!;
        TestBed.inject(SessionState).setUser({ ...user, id: 'outra-conta' });
        await render();
        expect(addFlow()).toBeNull();
        expect(dialogs()).toHaveLength(0);
      });

      it('does not open the add flow when the TV list empties while the menu closes', async () => {
        await showTvs([CASA]);
        menuButton().click();
        await render();
        menuRow('Conectar nova TV').click();
        store.tvs.set([]);
        store.status.set('unconfigured');
        await render();
        await render();
        expect(addFlow()).toBeNull();
      });

      it('replaces the TV sheet with the add flow', async () => {
        await openAddFlow();
        expect(switchSheet()).toBeNull();
        expect(addFlow()).not.toBeNull();
        expect(dialogs()).toHaveLength(1);
        expect(root.querySelector('app-tv-panel h2')?.textContent?.trim()).toBe('Conectar nova TV');
      });

      it('lets the add flow speak the failure while it is open', async () => {
        await openAddFlow();
        store.notice.set({ kind: 'error', text: 'A TV não respondeu a tempo.' });
        await render();
        expect(label()).toBe('Toque de Novo');
        expect(root.querySelector('app-tv-panel [role="alert"]')?.textContent?.trim()).toBe(
          'A TV não respondeu a tempo.',
        );
      });

      it('closes the add flow when the account stops being the owner', async () => {
        await openAddFlow();
        becomeGuest();
        await render();
        expect(addFlow()).toBeNull();
        expect(dialogs()).toHaveLength(0);
      });

      describe('with the exit animation on', () => {
        const tick = async (ms = 0) => {
          fixture.detectChanges();
          await vi.advanceTimersByTimeAsync(ms);
          fixture.detectChanges();
        };

        beforeEach(() => {
          Object.defineProperty(window, 'matchMedia', {
            value: () => ({ matches: false }),
            configurable: true,
          });
          vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        });

        afterEach(() => {
          vi.useRealTimers();
          Reflect.deleteProperty(window, 'matchMedia');
        });

        it('opens the add flow only after the TV sheet has left: one modal at a time', async () => {
          await showTvs();
          titleButton().click();
          await tick();
          addButton().click();
          await tick();
          expect(dialogs()).toHaveLength(1);
          expect(dialogs()[0].classList.contains('leaving')).toBe(true);
          expect(addFlow()).toBeNull();

          await tick(300);
          await tick();
          expect(switchSheet()).toBeNull();
          expect(dialogs()).toHaveLength(1);
          expect(addFlow()).not.toBeNull();
        });

        it('does not open the add flow if the account stopped being the owner during the exit', async () => {
          await showTvs();
          titleButton().click();
          await tick();
          addButton().click();
          await tick();
          becomeGuest();
          await tick(300);
          await tick();
          expect(addFlow()).toBeNull();
          expect(dialogs()).toHaveLength(0);
        });
      });
    });
  });
});

describe('TV_ROUTES', () => {
  let store: FakeTvStore;

  beforeEach(() => {
    store = createFakeTvStore();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'tv', children: TV_ROUTES }]),
        { provide: TvStore, useValue: store },
      ],
    });
  });

  const open = async (url: string) => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    harness.detectChanges();
    await harness.fixture.whenStable();
    harness.detectChanges();
    return harness;
  };
  const root = (harness: RouterTestingHarness) => harness.routeNativeElement as HTMLElement;

  it('/tv renders the TV page with the control and no panel open', async () => {
    const harness = await open('/tv');
    expect(root(harness).matches('app-tv-page')).toBe(true);
    expect(root(harness).querySelector('app-tv-control')).not.toBeNull();
    expect(root(harness).querySelector('app-tv-panel')).toBeNull();
  });

  it('/tv/apps goes to the control and opens the Apps panel, taking the parameter off the address', async () => {
    const harness = await open('/tv/apps');
    expect(root(harness).matches('app-tv-page')).toBe(true);
    expect(root(harness).querySelector('app-tv-panel app-tv-apps-modal')).not.toBeNull();
    expect(TestBed.inject(Router).url).toBe('/tv');
  });

  it('/tv/teclado goes to the control and opens the Keyboard panel', async () => {
    const harness = await open('/tv/teclado');
    expect(root(harness).querySelector('app-tv-keyboard')).not.toBeNull();
    expect(TestBed.inject(Router).url).toBe('/tv');
  });

  it('/tv/teclado marks the Teclado key as open, as a tap on it would', async () => {
    const harness = await open('/tv/teclado');
    const key = root(harness).querySelector('app-tv-bottom-keys button[aria-label="Teclado"]');
    expect(key?.getAttribute('aria-expanded')).toBe('true');
    expect(key?.classList.contains('open')).toBe(true);
  });

  it('an unknown panel name opens nothing', async () => {
    const harness = await open('/tv?painel=outro');
    expect(root(harness).querySelector('app-tv-panel')).toBeNull();
  });

  it('declares no tabs, so the shell draws no bottom bar, and takes over the header from the shell', async () => {
    await open('/tv');
    const data = collectShellData(TestBed.inject(Router).routerState.snapshot.root);
    expect(data.tabs ?? []).toEqual([]);
    // O título vazio vence o "TV" do módulo na casca: o cabeçalho é o da própria tela.
    expect(data.title).toBe('');
  });

  it('starts the store once, even after the redirect', async () => {
    await open('/tv/apps');
    expect(store.start).toHaveBeenCalledTimes(1);
    expect(store.stop).not.toHaveBeenCalled();
  });
});

describe('TvPage for a guest', () => {
  let root: HTMLElement;
  let fixture: ReturnType<typeof TestBed.createComponent<TvPage>>;

  const open = async () => {
    const store = createFakeTvStore();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: TvStore, useValue: store },
        { provide: TvAddApi, useValue: { pcs: vi.fn().mockResolvedValue([]) } },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: '1',
      email: 'a@b.c',
      displayName: 'Alice',
      role: 'guest',
    });
    fixture = TestBed.createComponent(TvPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    root = fixture.nativeElement as HTMLElement;
  };

  beforeEach(() => localStorage.clear());
  afterEach(() => {
    TestBed.inject(TvPrefs).reset();
    localStorage.clear();
  });

  it('gives the guest the same way back to Início, while keeping name, state, menu and power', async () => {
    await open();
    expect(root.querySelector('a.back')?.getAttribute('href')).toBe('/');
    expect(root.querySelector('a.back')?.getAttribute('aria-label')).toBe('Voltar ao Início');
    expect(root.querySelector('h1')?.textContent?.trim()).toBe('TV');
    expect(root.querySelector('button[aria-label="Desligar a TV"]')).not.toBeNull();
    expect(root.querySelector('.head button[aria-label="Mais opções"]')).not.toBeNull();
    expect(root.querySelector('app-tv-control')).not.toBeNull();
  });

  it('puts the state dot and power on the right, back and the menu on the left, for the guest too', async () => {
    await open();
    expect(
      [...root.querySelectorAll('.head .lead > *')].map((el) => el.getAttribute('aria-label')),
    ).toEqual(['Voltar ao Início', 'Mais opções']);
    expect(
      [...root.querySelectorAll('.head .actions > *')].map(
        (el) => el.getAttribute('aria-label') ?? el.tagName.toLowerCase(),
      ),
    ).toEqual(['app-status-indicator', 'Desligar a TV']);
  });

  it('shows the guest the menu without the one thing that changes the TV for everybody', async () => {
    await open();
    root.querySelector<HTMLButtonElement>('.head button[aria-label="Mais opções"]')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(
      [...root.querySelectorAll('app-tv-menu .ui-row-title, app-tv-menu .tile span')].map((el) =>
        el.textContent?.trim(),
      ),
    ).toEqual(['Apps da TV', 'Mais botões', 'Personalizar', 'Limpar', 'Conectar nova TV', 'Ajuda']);
    expect(root.querySelector('app-tv-menu a[href="/ajustes/sistema"]')).toBeNull();
    expect(root.querySelector('app-tv-menu .ui-chip')).toBeNull();
    expect(root.querySelector('app-tv-menu #tv-menu-for-all')).toBeNull();
  });

  it('never draws the settings button, not even for the guest: the header is back, the name and the right group', async () => {
    await open();
    const head = root.querySelector('.head')!;
    expect(head.children).toHaveLength(3);
    expect(head.children[0].classList.contains('lead')).toBe(true);
    expect(head.children[0].children).toHaveLength(2);
    expect(head.children[0].children[0].getAttribute('href')).toBe('/');
    expect(head.children[1].classList.contains('name')).toBe(true);
    expect(head.children[2].classList.contains('actions')).toBe(true);
    expect(head.querySelector('a[href="/ajustes"], a.settings')).toBeNull();
  });

  it('can name the TV for itself: the nickname is kept on this device, with no server involved', async () => {
    await open();
    TestBed.inject(TvPrefs).set({ name: 'Quarto da Alice' });
    fixture.detectChanges();
    expect(root.querySelector('h1')?.textContent?.trim()).toBe('Quarto da Alice');
    expect(JSON.parse(localStorage.getItem(tvPrefsStorageKey('1')) ?? 'null').name).toBe(
      'Quarto da Alice',
    );
  });
});

describe('TvPage by permission', () => {
  let store: FakeTvStore;
  let root: HTMLElement;
  let fixture: ReturnType<typeof TestBed.createComponent<TvPage>>;

  const ALL = [
    'module:tv',
    'tv:control',
    'tv:power',
    'tv:launch',
    'tv:edit-shortcuts',
    'tv:history',
    'module:training',
  ];
  const grant = (role: 'guest' | 'owner', ...permissions: string[]) =>
    TestBed.inject(SessionState).setUser({
      id: '1',
      email: 'a@b.c',
      displayName: 'Alice',
      role,
      permissions,
    });
  const render = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const open = async (role: 'guest' | 'owner', ...permissions: string[]) => {
    store = createFakeTvStore();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: TvStore, useValue: store },
        { provide: TvAddApi, useValue: { pcs: vi.fn().mockResolvedValue([]) } },
      ],
    });
    grant(role, ...permissions);
    fixture = TestBed.createComponent(TvPage);
    root = fixture.nativeElement as HTMLElement;
    await render();
  };
  const head = () => [...root.querySelectorAll('.head .lead > *, .head .actions > *')];
  /** O ponto de estado é um componente: o rótulo dele é o do botão que ele traz. */
  const labels = () =>
    head().map(
      (el) =>
        el.getAttribute('aria-label') ?? el.querySelector('button')?.getAttribute('aria-label'),
    );
  const STATE = 'Estado do controle: Conectada';
  const titleButton = () => root.querySelector('h1 button');
  const message = () => root.querySelector('app-tv-view-only .message .why')?.textContent?.trim();
  const buttonLabels = () =>
    [...root.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));

  beforeEach(() => localStorage.clear());
  afterEach(() => {
    TestBed.inject(TvPrefs).reset();
    localStorage.clear();
  });

  it('control only: the whole control and the name opens Personalizar; the menu holds only the options and Personalizar, and power is only the sleep', async () => {
    await open('guest', 'module:tv', 'tv:control');
    expect(labels()).toEqual(['Voltar ao Início', 'Mais opções', STATE, 'Apagar a tela da TV']);
    expect(root.querySelector('app-tv-control')).not.toBeNull();
    expect(root.querySelector('app-tv-view-only')).toBeNull();
    expect(titleButton()?.getAttribute('aria-label')).toBe('TV, personalizar');
    expect(root.querySelector('app-status-indicator')).not.toBeNull();
    // Os atalhos de cima são figuras (sem tv:launch), e o resto do controle segue inteiro.
    expect(root.querySelectorAll('button.shortcut')).toHaveLength(0);
    expect(root.querySelector('button[aria-label="Mudo"]')).not.toBeNull();
  });

  it('control only: the menu has no Apps row and no panel of options, and the cleaning opens its own confirmation', async () => {
    await open('guest', 'module:tv', 'tv:control');
    root.querySelector<HTMLButtonElement>('.head button[aria-label="Mais opções"]')!.click();
    await render();
    expect(
      [...root.querySelectorAll('app-tv-menu .ui-row-title, app-tv-menu .tile span')].map((el) =>
        el.textContent?.trim(),
      ),
    ).toEqual(['Mais botões', 'Personalizar', 'Limpar', 'Conectar nova TV', 'Ajuda']);
    [...root.querySelectorAll<HTMLButtonElement>('app-tv-menu button.tile')]
      .find((row) => row.textContent?.includes('Limpar'))!
      .click();
    await render();
    await render();
    expect(root.querySelector('app-tv-menu')).toBeNull();
    expect(root.querySelector('app-tv-panel')).toBeNull();
    expect(root.querySelector('app-tv-cleanup-sheet h2')?.textContent).toBe('Limpar a TV?');
  });

  it('launch and edit, no control: the message and the shortcuts, the menu, no power, the name is only text', async () => {
    await open('guest', 'module:tv', 'tv:launch', 'tv:edit-shortcuts');
    expect(labels()).toEqual(['Voltar ao Início', 'Mais opções', STATE]);
    expect(root.querySelector('app-tv-control')).toBeNull();
    expect(message()).toBe('Você pode ver a TV, mas não controlá-la.');
    expect(root.querySelectorAll('button.shortcut:not(.add)')).toHaveLength(3);
    // O nome é só o nome: sem botão, sem "personalizar" no nome acessível, e a mesma caixa para a altura não mudar.
    expect(titleButton()).toBeNull();
    const h1 = root.querySelector('h1')!;
    expect(h1.textContent?.trim()).toBe('TV');
    expect(h1.querySelector('.title.plain')).not.toBeNull();
    expect(h1.querySelector('[aria-haspopup]')).toBeNull();
  });

  it('view only: the state, the name and a single sentence; nothing to tap but the state dot and the menu', async () => {
    await open('guest', 'module:tv');
    expect(labels()).toEqual(['Voltar ao Início', 'Mais opções', STATE]);
    expect(message()).toBe('Você pode ver a TV, mas não controlá-la.');
    expect(root.querySelector('app-tv-control')).toBeNull();
    expect(root.querySelectorAll('.shortcut.still')).toHaveLength(3);
    expect(buttonLabels()).toEqual(['Mais opções', 'Estado do controle: Conectada']);
    expect(root.querySelector('.tv-notice.shown')).toBeNull();
  });

  it('everything, as the owner: the same page as always', async () => {
    await open('owner', ...ALL);
    expect(labels()).toEqual(['Voltar ao Início', 'Mais opções', STATE, 'Desligar a TV']);
    expect(root.querySelector('app-tv-control')).not.toBeNull();
    expect(root.querySelector('app-tv-view-only')).toBeNull();
    expect(titleButton()?.getAttribute('aria-label')).toBe('TV, personalizar');
    expect(root.querySelectorAll('button.shortcut:not(.add)')).toHaveLength(3);
  });

  it('the owner whose response carries no list is not locked out of anything', async () => {
    store = createFakeTvStore();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: TvStore, useValue: store },
        { provide: TvAddApi, useValue: { pcs: vi.fn().mockResolvedValue([]) } },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: '1',
      email: 'a@b.c',
      displayName: 'Dono',
      role: 'owner',
    });
    fixture = TestBed.createComponent(TvPage);
    root = fixture.nativeElement as HTMLElement;
    await render();
    expect(labels()).toEqual(['Voltar ao Início', 'Mais opções', STATE, 'Desligar a TV']);
  });

  it('power alone shows the power button, and the header keeps its three groups', async () => {
    await open('guest', 'module:tv', 'tv:power');
    expect(labels()).toEqual(['Voltar ao Início', 'Mais opções', STATE, 'Desligar a TV']);
    expect(root.querySelector('.head')!.children).toHaveLength(3);
  });

  it('no module:tv: a short sentence instead of the control, no state dot, no Apps, no power', async () => {
    await open('guest', 'module:training');
    expect(root.querySelector('.blocked')?.textContent?.trim()).toBe(
      'Esta conta não tem acesso à TV.',
    );
    expect(root.querySelector('app-tv-control, app-tv-view-only')).toBeNull();
    expect(root.querySelector('app-status-indicator')).toBeNull();
    expect(labels()).toEqual(['Voltar ao Início']);
  });

  it('keeps the header in three groups whatever the buttons, so the name never leaves the middle', async () => {
    for (const permissions of [['module:tv'], ['module:tv', 'tv:control', 'tv:power'], ALL]) {
      TestBed.resetTestingModule();
      await open('guest', ...permissions);
      const header = root.querySelector('.head')!;
      expect([...header.children].map((el) => el.className.split(' ')[0])).toEqual([
        'lead',
        'name',
        'actions',
      ]);
    }
  });

  it('follows the session: the control, power and the menu appear and go away with the permissions', async () => {
    await open('guest', 'module:tv');
    expect(root.querySelector('app-tv-control')).toBeNull();

    grant('guest', 'module:tv', 'tv:control', 'tv:power', 'tv:launch');
    await render();
    expect(root.querySelector('app-tv-control')).not.toBeNull();
    expect(root.querySelector('app-tv-view-only')).toBeNull();
    expect(labels()).toEqual(['Voltar ao Início', 'Mais opções', STATE, 'Desligar a TV']);

    grant('guest', 'module:tv');
    await render();
    expect(root.querySelector('app-tv-control')).toBeNull();
    expect(message()).toBe('Você pode ver a TV, mas não controlá-la.');
    expect(labels()).toEqual(['Voltar ao Início', 'Mais opções', STATE]);
  });

  it('closes a sheet or panel that was open when the permission to use it goes away', async () => {
    await open('guest', ...ALL);
    root.querySelector<HTMLButtonElement>('button[aria-label="Desligar a TV"]')!.click();
    await render();
    expect(root.querySelector('app-power-sheet')).not.toBeNull();
    root.querySelector<HTMLButtonElement>('h1 button')!.click();
    await render();

    grant('guest', 'module:tv', 'tv:launch');
    await render();
    expect(root.querySelector('app-power-sheet')).toBeNull();
    expect(root.querySelector('app-tv-customize-sheet')).toBeNull();

    // E não volta sozinho se a permissão voltar.
    grant('guest', ...ALL);
    await render();
    expect(root.querySelector('app-power-sheet')).toBeNull();
    expect(root.querySelector('app-tv-customize-sheet')).toBeNull();
  });

  it('closes the keyboard panel when the control goes away', async () => {
    await open('guest', 'module:tv', 'tv:control');
    expect(root.querySelector('button[aria-label="Apps da TV"]')).toBeNull();
    expect(root.querySelector('button[aria-label="Mais opções"]')).not.toBeNull();
    root.querySelector<HTMLButtonElement>('button[aria-label="Teclado"]')!.click();
    await render();
    expect(root.querySelector('app-tv-keyboard')).not.toBeNull();
    grant('guest', 'module:tv');
    await render();
    expect(root.querySelector('app-tv-keyboard')).toBeNull();
  });

  it('the reason goes to whoever still has a button that goes dim, and not to a viewer, who has none', async () => {
    await open('guest', 'module:tv', 'tv:control');
    store.canSend.set(false);
    store.disabledReason.set(
      'O computador que controla a TV está desligado, então os botões não funcionam agora.',
    );
    await render();
    expect(root.querySelector('.tv-notice.shown')).not.toBeNull();

    // O desligar apaga sem o controle: o motivo continua à vista.
    grant('guest', 'module:tv', 'tv:power');
    await render();
    expect(root.querySelector('.tv-notice.shown')).not.toBeNull();

    // Os atalhos que abrem apps apagam sem o controle: idem.
    grant('guest', 'module:tv', 'tv:launch');
    await render();
    expect(root.querySelector('.tv-notice.shown')).not.toBeNull();

    // Só ver: nenhum botão para explicar.
    grant('guest', 'module:tv');
    await render();
    expect(root.querySelector('.tv-notice.shown')).toBeNull();
    grant('guest', 'module:tv', 'tv:edit-shortcuts');
    await render();
    expect(root.querySelector('.tv-notice.shown')).toBeNull();
  });
});

describe('TV_ROUTES by permission', () => {
  let store: FakeTvStore;

  const open = async (url: string, ...permissions: string[]) => {
    store = createFakeTvStore();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'tv', children: TV_ROUTES }]),
        { provide: TvStore, useValue: store },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: '1',
      email: 'a@b.c',
      displayName: 'Alice',
      role: 'guest',
      permissions,
    });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    harness.detectChanges();
    await harness.fixture.whenStable();
    harness.detectChanges();
    return harness.routeNativeElement as HTMLElement;
  };

  beforeEach(() => localStorage.clear());
  afterEach(() => {
    TestBed.inject(TvPrefs).reset();
    localStorage.clear();
  });

  it('the old Apps address opens nothing for who has no way to use it, and still leaves the address clean', async () => {
    const root = await open('/tv/apps', 'module:tv', 'tv:power');
    expect(root.querySelector('app-tv-panel')).toBeNull();
    expect(TestBed.inject(Router).url).toBe('/tv');
  });

  it('the old Apps address opens nothing for who only controls: the cleaning lives in the menu', async () => {
    const root = await open('/tv/apps', 'module:tv', 'tv:control');
    expect(root.querySelector('app-tv-panel')).toBeNull();
    expect(TestBed.inject(Router).url).toBe('/tv');
  });

  it('the old Apps address opens it for who can open apps', async () => {
    const root = await open('/tv/apps', 'module:tv', 'tv:launch');
    expect(root.querySelector('app-tv-panel app-tv-apps-modal')).not.toBeNull();
    expect(TestBed.inject(Router).url).toBe('/tv');
  });

  it('the old keyboard address opens nothing for who cannot control', async () => {
    const root = await open('/tv/teclado', 'module:tv', 'tv:launch');
    expect(root.querySelector('app-tv-panel, app-tv-keyboard')).toBeNull();
    expect(TestBed.inject(Router).url).toBe('/tv');
  });

  it('the old keyboard address opens the keyboard for who can control', async () => {
    const root = await open('/tv/teclado', 'module:tv', 'tv:control');
    expect(root.querySelector('app-tv-keyboard')).not.toBeNull();
  });
});
