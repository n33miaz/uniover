import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  APP_HANDOVER_ENV,
  APP_HANDOVER_NAVIGATE,
} from '../../../core/native/app-handover/app-handover.service';
import { SessionState } from '../../../core/session/session-state';
import { TvAddApi } from '../data/tv-add-api';
import { TvOwnPcs } from '../data/tv-own-pcs';
import { TvPrefs } from '../data/tv-prefs';
import { TvSelection } from '../data/tv-selection';
import { TvStore } from '../data/tv-store';
import { FakeTvStore, createFakeTvStore, makeTv } from '../tv-test-kit';
import { TourService } from '../../../shared/ui/tour/tour.service';
import { TvIcon, TvIconName } from '../../../shared/ui/tv-icon';
import { TvMenu, TvMenuChoice } from './tv-menu';

describe('TvMenu', () => {
  let store: FakeTvStore;
  let fixture: ReturnType<typeof TestBed.createComponent<TvMenu>>;
  let root: HTMLElement;
  let chosen: TvMenuChoice[];

  const GUEST_TV = ['module:tv', 'tv:control', 'tv:launch'];
  const ANDROID_WITH_SETTINGS = [
    'tv.remote',
    'tv.kind.android',
    'tv.adb',
    'tv.settings.open.v1',
    'tv.key.INPUT',
  ];
  /** Todas as linhas e botões do menu, na ordem da tela. */
  const rows = () =>
    [...root.querySelectorAll('.ui-row .ui-row-title, .tile span')].map((node) =>
      node.textContent?.trim(),
    );
  const tiles = () =>
    [...root.querySelectorAll('.on-tv .tile')].map((tile) => tile.textContent?.trim());
  const headings = () =>
    [...root.querySelectorAll('h3')].map((heading) => heading.textContent?.trim());
  const control = (label: string) =>
    [...root.querySelectorAll<HTMLButtonElement>('button.ui-row, button.tile')].find(
      (button) => button.textContent?.trim() === label,
    );

  const mount = (guest: readonly string[] | null = null) => {
    store = createFakeTvStore();
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: TvStore, useValue: store }],
    });
    if (guest) {
      TestBed.inject(SessionState).setUser({
        id: 'g',
        email: 'g@example.com',
        displayName: 'Gi',
        role: 'guest',
        permissions: [...guest],
      });
    }
    fixture = TestBed.createComponent(TvMenu);
    chosen = [];
    fixture.componentInstance.choose.subscribe((choice) => chosen.push(choice));
    fixture.detectChanges();
    root = fixture.nativeElement;
  };

  const useTv = (capabilities: string[], overrides = {}) => {
    TestBed.inject(TvSelection).setTvs([
      makeTv('tv', { isDefault: true, capabilities, ...overrides }),
    ]);
    fixture.detectChanges();
  };

  beforeEach(() => localStorage.clear());

  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.inject(TvPrefs).reset();
    localStorage.clear();
  });

  it('gathers the control, the actions on the TV, what is for everybody and the help, in four blocks', () => {
    mount();
    expect(rows()).toEqual([
      'Apps da TV',
      'Mais botões',
      'Personalizar',
      'Limpar',
      'Gerenciar TVs',
      'Ajuda',
    ]);
    expect(headings()).toEqual(['Na TV', 'Para todos']);
    // O título do grupo diz que afeta todos, uma vez só: nenhuma linha repete o aviso.
    expect(root.textContent).not.toContain('Afeta todos');
    expect(root.querySelector('.ui-chip')).toBeNull();
    const bind = root.querySelector<HTMLAnchorElement>('a[href="/ajustes/sistema"]')!;
    expect(bind.querySelector('.ui-row-title')?.textContent?.trim()).toBe('Gerenciar TVs');
  });

  it('asks the screen to open Apps, More buttons, Customize, the cleaning or the help, and leaves the closing to the screen', () => {
    mount();
    useTv(['tv.remote', 'tv.kind.android', 'tv.adb', 'tv.key.INPUT', 'tv.key.GUIDE']);
    // Dois guias (a internet e configurar): a linha Ajuda abre a folha que os lista.
    control('Apps da TV')!.click();
    control('Mais botões')!.click();
    control('Personalizar')!.click();
    control('Limpar')!.click();
    control('Ajuda')!.click();
    expect(chosen).toEqual(['apps', 'keys', 'customize', 'cleanup', 'help']);
    for (const label of ['Mais botões', 'Personalizar', 'Limpar', 'Ajuda']) {
      expect(control(label)!.getAttribute('aria-haspopup'), label).toBe('dialog');
    }
  });

  it('has no "Mais botões" row when every key the TV has is already on the main screen', () => {
    mount();
    // Uma Android com a grade cheia e só as Entradas declaradas: ainda cabem em Mais botões.
    expect(rows()).toContain('Mais botões');
    // As três teclas da TV escolhidas para a tela principal fecham uma fileira nova: nada sobra para Mais botões.
    useTv(['tv.remote', 'tv.kind.android', 'tv.key.v3', 'tv.key.GUIDE', 'tv.key.INFO']);
    TestBed.inject(TvPrefs).set({ extraKeys: ['INPUT', 'GUIDE', 'INFO'] });
    fixture.detectChanges();
    expect(rows()).not.toContain('Mais botões');
  });

  it('has a fixed name for the Apps row', () => {
    mount();
    expect(rows()[0]).toBe('Apps da TV');
  });

  it('has no Apps row, and no panel of options in its place, for who only controls', () => {
    mount(['module:tv', 'tv:control']);
    expect(rows()).not.toContain('Apps da TV');
    expect(rows()).not.toContain('Opções da TV');
    expect(rows()).toContain('Limpar');
  });

  it('says "Configurar TV" while no computer controls the TV, and has no setup guide to point to', () => {
    mount();
    store.status.set('unconfigured');
    fixture.detectChanges();
    expect(rows()).toContain('Configurar TV');
    expect(root.querySelectorAll('a[href="/tv/configurar"]')).toHaveLength(1);
    // Só resta o guia da internet: a linha Ajuda leva direto a ele.
    expect(root.querySelector('a[href="/tv/internet"] .ui-row-title')?.textContent?.trim()).toBe(
      'Ajuda',
    );
  });

  it('offers "Configurar TV" instead of "Conectar nova TV" to an owner with no TVs and the agent off', () => {
    mount();
    TestBed.inject(SessionState).setUser({
      id: 'o',
      email: 'o@example.com',
      displayName: 'Dono',
      role: 'owner',
    });
    store.tvs.set([]);
    store.status.set('agent-off');
    fixture.detectChanges();
    expect(rows()).not.toContain('Conectar nova TV');
    expect(rows()).toContain('Configurar TV');
    expect(rows()).not.toContain('Gerenciar TVs');
    expect(root.querySelectorAll('a[href="/tv/configurar"]')).toHaveLength(1);
    store.tvs.set([makeTv('tv')]);
    fixture.detectChanges();
    expect(rows()).toContain('Conectar nova TV');
  });

  it('never shows the guest what changes the TV for everybody', () => {
    mount(GUEST_TV);
    expect(rows()).toEqual([
      'Apps da TV',
      'Mais botões',
      'Personalizar',
      'Limpar',
      'Conectar nova TV',
      'Ajuda',
    ]);
    expect(headings()).toEqual(['Na TV']);
    expect(root.querySelector('a[href="/ajustes/sistema"]')).toBeNull();
    expect(root.querySelector('a[href="/tv/configurar"]')).toBeNull();
  });

  it('drops the rows the guest has no permission for, and the group that would be left empty', () => {
    mount(['module:tv']);
    expect(rows()).toEqual(['Conectar nova TV']);
    expect(root.querySelectorAll('.ui-group')).toHaveLength(1);
    expect(root.querySelector('.on-tv')).toBeNull();
  });

  it('opens the step by step for an account with or without a PC of its own', async () => {
    mount(['module:tv']);
    control('Conectar nova TV')!.click();
    expect(chosen).toEqual(['add']);

    vi.spyOn(TestBed.inject(TvAddApi), 'pcs').mockResolvedValue([]);
    await TestBed.inject(TvOwnPcs).load();
    fixture.detectChanges();
    control('Conectar nova TV')!.click();
    expect(chosen).toEqual(['add', 'add']);
    expect(root.querySelector('a[href="/conectar"]')).toBeNull();
  });

  describe('sharing the TV', () => {
    const share = () =>
      [...root.querySelectorAll<HTMLAnchorElement>('a.ui-row, a.tile')].filter(
        (link) => link.textContent?.trim() === 'Compartilhar TV',
      );
    const accounts = [
      ['the administrator', null],
      ['another account', GUEST_TV],
    ] as const;

    it.each(accounts)('opens "Convidar" of the family with this TV chosen, for %s', (_, guest) => {
      mount(guest);
      useTv(['tv.remote', 'tv.kind.android'], { isOwner: true });
      expect(share()).toHaveLength(1);
      const address = new URL(share()[0].href);
      expect(address.pathname).toBe('/familia/convidar');
      expect(Object.fromEntries(address.searchParams)).toEqual({
        modulo: 'module:tv',
        coisa: 'tv',
      });
    });

    it.each(accounts)('is there for a TV without a computer of %s', (_, guest) => {
      mount(guest);
      useTv([], { isOwner: true, agentSlug: null, appOnly: true });
      expect(share()).toHaveLength(1);
    });

    it.each(accounts)('is not there for a TV that %s received', (_, guest) => {
      mount(guest);
      useTv(['tv.remote', 'tv.kind.android'], { isOwner: false, sharedBy: 'Bia' });
      expect(rows()).not.toContain('Compartilhar TV');
      // A server that does not say whose the TV is, and names no computer to who is not the owner.
      useTv(['tv.remote', 'tv.kind.android'], { agentSlug: null });
      expect(rows()).not.toContain('Compartilhar TV');
    });
  });

  describe('a TV received from another person', () => {
    const received = () =>
      root.querySelector('app-received-from')?.textContent?.replace(/\s+/g, ' ').trim();

    it('has its name with whose it is and until when', () => {
      mount(GUEST_TV);
      const until = new Date();
      until.setDate(until.getDate() + 1);
      until.setHours(18, 0, 0, 0);
      useTv([], {
        nickname: 'Sala',
        standardName: 'TV 1',
        isOwner: false,
        sharedBy: 'Bia',
        until: until.toISOString(),
      });
      expect(rows()[0]).toBe('Sala');
      expect(received()).toBe('De Bia Até amanhã, 18h');
    });

    it('says only whose it is when it has no end', () => {
      mount(GUEST_TV);
      useTv([], { nickname: 'Sala', standardName: 'TV 1', isOwner: false, sharedBy: 'Bia' });
      expect(received()).toBe('De Bia');
    });

    it('says nothing for a TV of the own account', () => {
      mount(GUEST_TV);
      useTv([], { nickname: 'Sala', standardName: 'TV 1', isOwner: true });
      expect(received()).toBeUndefined();
      expect(rows()).not.toContain('Sala');
    });
  });

  describe('the actions on the TV', () => {
    it('are side by side in their own block, named for what they open on the TV', () => {
      mount();
      useTv(ANDROID_WITH_SETTINGS);
      expect(tiles()).toEqual(['Limpar', 'Wi-Fi da TV']);
      expect(root.querySelectorAll('.on-tv button.tile')).toHaveLength(2);
      expect(root.querySelector('.on-tv')?.getAttribute('aria-labelledby')).toBe('tv-menu-on-tv');
    });

    it('offers Wi-Fi only where the agent declares it', () => {
      mount();
      expect(tiles()).toEqual(['Limpar']);
      useTv(['tv.remote', 'tv.kind.android', 'tv.adb', 'tv.settings.open.v1']);
      expect(tiles()).toEqual(['Limpar', 'Wi-Fi da TV']);
    });

    it('does not repeat the inputs and the settings, which are keys of the remote', () => {
      mount();
      useTv(['tv.remote', 'tv.kind.samsung', 'tv.key.INPUT'], { kind: 'samsung' });
      expect(tiles()).toEqual([]);
      expect(headings()).not.toContain('Na TV');
    });

    it('has no block at all when nothing is left to do on the TV', () => {
      mount();
      useTv(['tv.remote', 'tv.kind.samsung'], { kind: 'samsung' });
      expect(root.querySelector('.on-tv')).toBeNull();
      expect(headings()).not.toContain('Na TV');
    });

    it('asks the screen to run each action, and the screen closes the menu first', () => {
      mount();
      useTv(ANDROID_WITH_SETTINGS);
      control('Wi-Fi da TV')!.click();
      control('Limpar')!.click();
      expect(chosen).toEqual(['network', 'cleanup']);
    });

    it('never sends anything just by being shown: nothing runs until the tap', () => {
      mount();
      useTv(ANDROID_WITH_SETTINGS);
      expect(chosen).toEqual([]);
      expect(store.openSettings).not.toHaveBeenCalled();
      expect(store.sendKey).not.toHaveBeenCalled();
      expect(store.cleanup).not.toHaveBeenCalled();
    });

    it('keeps the cleaning dimmed but reachable without an agent, and a tap does nothing', () => {
      mount();
      store.canSend.set(false);
      fixture.detectChanges();
      const clean = control('Limpar')!;
      expect(clean.disabled).toBe(false);
      expect(clean.getAttribute('aria-disabled')).toBe('true');
      clean.click();
      expect(chosen).toEqual([]);
    });

    it('says "Limpando…" while it works and ignores a second tap', () => {
      mount();
      store.cleaning.set(true);
      fixture.detectChanges();
      const clean = control('Limpando…')!;
      expect(clean.getAttribute('aria-disabled')).toBe('true');
      expect(root.querySelector('app-tv-icon.spin')).not.toBeNull();
      clean.click();
      expect(chosen).toEqual([]);
      store.cleaning.set(false);
      fixture.detectChanges();
      expect(control('Limpar')!.getAttribute('aria-disabled')).toBeNull();
    });

    const iconPath = (name: TvIconName): string => {
      const icon = TestBed.createComponent(TvIcon);
      icon.componentRef.setInput('name', name);
      icon.detectChanges();
      return icon.nativeElement.querySelector('path')?.getAttribute('d') ?? '';
    };
    const drawing = (node: Element | undefined | null) =>
      node?.querySelector('svg path, .ui-tile path')?.getAttribute('d') ?? '';

    it('keeps the wifi drawing for Wi-Fi da TV and gives the help another one, so they are told apart', () => {
      mount();
      useTv(ANDROID_WITH_SETTINGS);
      const wifi = drawing(control('Wi-Fi da TV'));
      const help = drawing(control('Ajuda'));
      expect(wifi).toBe(iconPath('wifi'));
      expect(help).toBe(iconPath('info'));
      expect(help).not.toBe(wifi);
    });
  });

  describe('for everybody', () => {
    it('gives TV Livre the house and Gerenciar TVs the TV, so the rows are told apart without reading', () => {
      mount();
      useTv([...ANDROID_WITH_SETTINGS, 'tv.livre.v1']);
      const livre = root.querySelector<HTMLAnchorElement>('a[href="/tv/livre"]')!;
      const manage = root.querySelector<HTMLAnchorElement>('a[href="/ajustes/sistema"]')!;
      const path = (row: Element) => row.querySelector('.ui-tile path')?.getAttribute('d');
      const render = (name: TvIconName) => {
        const icon = TestBed.createComponent(TvIcon);
        icon.componentRef.setInput('name', name);
        icon.detectChanges();
        return icon.nativeElement.querySelector('path')?.getAttribute('d');
      };
      expect(path(livre)).toBe(render('home'));
      expect(path(manage)).toBe(render('tv'));
      expect(root.querySelectorAll('#tv-menu-for-all ~ .ui-group .ui-row')).toHaveLength(2);
    });
  });

  describe('the help', () => {
    it('opens a sheet from one row when there are two guides', () => {
      mount();
      expect(root.querySelector('a[href="/tv/internet"]')).toBeNull();
      expect(root.querySelector('a[href="/tv/configurar"]')).toBeNull();
      expect(control('Ajuda')).toBeDefined();
    });

    it('goes straight to the only guide there is', () => {
      mount(GUEST_TV);
      expect(control('Ajuda')).toBeUndefined();
      const link = root.querySelector<HTMLAnchorElement>('a[href="/tv/internet"]')!;
      expect(link.querySelector('.ui-row-title')?.textContent?.trim()).toBe('Ajuda');
    });

    it('counts the tour as one more line: whoever has one guide, or none, gets the sheet too', () => {
      vi.spyOn(TourService.prototype, 'available').mockReturnValue(true);
      for (const account of [null, GUEST_TV, ['module:tv', 'tv:launch']]) {
        mount(account);
        expect(root.querySelector('a[href="/tv/internet"]')).toBeNull();
        control('Ajuda')!.click();
        expect(chosen).toEqual(['help']);
        TestBed.resetTestingModule();
      }
    });

    it('is not there for an account that controls nothing and administers nothing', () => {
      mount(['module:tv', 'tv:launch']);
      expect(rows()).toEqual(['Apps da TV', 'Conectar nova TV']);
    });
  });

  describe('the installed app', () => {
    const navigate = vi.fn<(url: string) => void>();
    const mountOn = (userAgent: string) => {
      TestBed.configureTestingModule({
        providers: [
          {
            provide: APP_HANDOVER_ENV,
            useValue: { userAgent, topLevel: true, automated: false },
          },
          { provide: APP_HANDOVER_NAVIGATE, useValue: navigate },
        ],
      });
      mount();
    };

    beforeEach(() => {
      navigate.mockClear();
      history.replaceState(null, '', '/tv');
    });
    afterEach(() => history.replaceState(null, '', '/'));

    it('offers to stay in the browser and, once chosen, to open the app', () => {
      mountOn('Mozilla/5.0 (Linux; Android 14; Pixel 7) Chrome/126.0.0.0 Mobile Safari/537.36');
      expect(control('Abrir no aplicativo')).toBeUndefined();
      control('Continuar no navegador')!.click();
      fixture.detectChanges();
      expect(control('Continuar no navegador')).toBeUndefined();
      expect(navigate).not.toHaveBeenCalled();
      control('Abrir no aplicativo')!.click();
      fixture.detectChanges();
      expect(navigate).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^intent:/));
      expect(control('Continuar no navegador')).toBeDefined();
    });

    it('is not mentioned where the browser cannot open it', () => {
      mountOn('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Safari/604.1');
      expect(rows()).not.toContain('Continuar no navegador');
      expect(rows()).not.toContain('Abrir no aplicativo');
    });
  });

  describe('the removed suggestions', () => {
    it('come back from Personalizar for who controls, so the menu does not carry the row', () => {
      mount();
      TestBed.inject(TvPrefs).set({ dismissedSuggestions: ['netflix', 'max'] });
      fixture.detectChanges();
      expect(rows()).not.toContain('Mostrar sugestões de atalhos');
    });

    it('come back from the menu only for who edits shortcuts and has no Personalizar, and only when there is one', () => {
      mount(['module:tv', 'tv:edit-shortcuts']);
      expect(rows()).not.toContain('Mostrar sugestões de atalhos');
      TestBed.inject(TvPrefs).set({ dismissedSuggestions: ['netflix', 'max'] });
      fixture.detectChanges();
      const restore = control('Mostrar sugestões de atalhos')!;
      expect(restore).toBeDefined();
      restore.click();
      fixture.detectChanges();
      expect(TestBed.inject(TvPrefs).dismissedSuggestions()).toEqual([]);
      expect(rows()).not.toContain('Mostrar sugestões de atalhos');
    });
  });
});
