import { DestroyRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TvAutoCleanup } from './data/tv-auto-cleanup';
import { TvPrefs } from './data/tv-prefs';
import { TvPage } from './tv-page';
import { mountTvPage, resetTvPage, tvPageActions } from './tv-page-group-cases-kit';
import { FakeTvStore, makeTv } from './tv-test-kit';

describe('TvPage', () => {
  let store: FakeTvStore;
  let fixture: ReturnType<typeof TestBed.createComponent<TvPage>>;
  let root: HTMLElement;

  const { render, byLabel, menuButton, openApps, chooseOnTv } =
    tvPageActions(() => ({ fixture, root }));
  const line = () => root.querySelector<HTMLElement>('.tv-notice.shown');
  const label = () => line()?.querySelector('.label')?.textContent?.trim() ?? null;

  beforeEach(async () => {
    ({ store, fixture, root } = await mountTvPage());
  });

  afterEach(resetTvPage);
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
});
