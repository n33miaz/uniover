import { HttpErrorResponse } from '@angular/common/http';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { ClockService } from '../../../core/time/clock.service';
import { TvApi } from '../data/tv-api';
import { makeShortcut } from '../tv-test-kit';
import { TvLivreApi } from './data/livre-api';
import { TvLivreStore } from './data/livre-store';
import { DEFAULT_LIVRE_CONFIG, TvLivreView } from './data/livre-types';
import { LIVRE_PHOTO_REDUCER } from './data/photo-fit';
import { LivrePage } from './livre.page';

const APPS = [
  { package: 'com.exemplo.alfa', factory: false, disabled: false },
  { package: 'com.exemplo.beta', factory: false, disabled: false },
  { package: 'com.exemplo.gama', factory: false, disabled: false },
  { package: 'com.exemplo.fabrica', factory: true, disabled: false },
];

function view(overrides: Partial<TvLivreView> = {}): TvLivreView {
  return {
    available: true,
    supported: true,
    installed: true,
    version: null,
    publishedVersion: null,
    isHome: false,
    factoryLauncher: null,
    disabledPackages: [],
    apps: APPS,
    stateAt: '2026-10-31T12:00:00Z',
    config: DEFAULT_LIVRE_CONFIG,
    hasPhoto: false,
    revision: 0,
    extended: false,
    launcherLevel: null,
    applyDeferred: false,
    notice: null,
    ...overrides,
  };
}

describe('LivrePage', () => {
  const api = {
    get: vi.fn(),
    refresh: vi.fn(),
    saveConfig: vi.fn(),
    apply: vi.fn(),
    install: vi.fn(),
    setHome: vi.fn(),
    restore: vi.fn(),
    sleep: vi.fn(),
    putPhoto: vi.fn(),
    photo: vi.fn(),
    deletePhoto: vi.fn(),
  };
  const tvApi = { shortcuts: vi.fn(), sendKey: vi.fn() };
  const reducer = vi.fn();
  let fixture: ComponentFixture<LivrePage>;
  let el: HTMLElement;

  beforeEach(() => {
    for (const fn of [...Object.values(api), tvApi.shortcuts, tvApi.sendKey, reducer])
      fn.mockReset();
    api.get.mockResolvedValue(view());
    api.photo.mockResolvedValue(null);
    tvApi.shortcuts.mockResolvedValue([
      makeShortcut(1, { package: 'com.exemplo.alfa', tvLabel: 'Alfa' }),
      makeShortcut(2, { package: 'com.exemplo.beta', tvLabel: 'Beta' }),
      makeShortcut(3, { package: 'com.exemplo.gama', tvLabel: 'Gama' }),
      makeShortcut(4, { package: 'com.exemplo.fabrica', tvLabel: 'Fábrica' }),
    ]);
    TestBed.configureTestingModule({
      providers: [
        { provide: TvLivreApi, useValue: api },
        { provide: TvApi, useValue: tvApi },
        { provide: LIVRE_PHOTO_REDUCER, useValue: reducer },
      ],
    });
    TestBed.inject(ClockService).now.set(new Date('2026-10-31T21:05:00'));
    TestBed.inject(SessionState).setUser({
      id: 'conta-dono',
      email: 'dono@exemplo.com',
      displayName: 'Dono',
      role: 'owner',
    });
  });

  afterEach(() => localStorage.clear());

  async function render(): Promise<void> {
    fixture = TestBed.createComponent(LivrePage);
    el = fixture.nativeElement as HTMLElement;
    await fixture.whenStable();
    TestBed.tick();
    await fixture.whenStable();
  }

  const q = <T extends HTMLElement>(selector: string) => el.querySelector<T>(selector)!;
  const qa = <T extends HTMLElement>(selector: string) =>
    Array.from(el.querySelectorAll<T>(selector));
  const tab = (label: string) =>
    qa<HTMLButtonElement>('[role="tab"]').find((t) => t.textContent?.trim() === label)!;
  const button = (label: string) =>
    qa<HTMLButtonElement>('button, label.ui-btn').find((b) => b.textContent?.trim() === label);

  async function open(label: string) {
    tab(label).click();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  async function change() {
    await fixture.whenStable();
    fixture.detectChanges();
  }

  describe('loading', () => {
    it('shows a skeleton of the screen, with a label for the screen reader, until the state arrives', async () => {
      let release!: (value: TvLivreView) => void;
      api.get.mockReturnValue(new Promise<TvLivreView>((resolve) => (release = resolve)));
      fixture = TestBed.createComponent(LivrePage);
      el = fixture.nativeElement as HTMLElement;
      fixture.detectChanges();
      await Promise.resolve();
      fixture.detectChanges();
      expect(el.querySelector('app-loading-frame')).not.toBeNull();
      expect(el.querySelector('[role="status"]')?.textContent).toContain('Carregando o TV Livre');
      expect(el.querySelectorAll('.ui-skeleton').length).toBeGreaterThan(0);
      expect(el.querySelector('[role="tablist"]')).toBeNull();
      release(view());
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(el.querySelector('app-loading-frame')).toBeNull();
      });
      expect(el.querySelector('[role="tablist"]')).not.toBeNull();
    });

    it('says what went wrong in a short sentence and reads again on "Tentar de Novo"', async () => {
      api.get.mockRejectedValueOnce(new Error('rede'));
      await render();
      expect(q('[role="alert"]').textContent).toContain('Não foi possível');
      expect(el.querySelector('[role="tablist"]')).toBeNull();
      button('Tentar de Novo')!.click();
      await change();
      expect(el.querySelector('[role="tablist"]')).not.toBeNull();
    });
  });

  describe('tabs', () => {
    it('starts with installation alone until the launcher is installed', async () => {
      api.get.mockResolvedValue(view({ installed: false }));
      await render();
      // Uma aba só não é escolha nenhuma: a fileira nem aparece.
      expect(qa('[role="tab"]')).toEqual([]);
      expect(el.querySelector('[role="tablist"], [role="tabpanel"]')).toBeNull();
      expect(el.querySelector('app-livre-install-tab')).not.toBeNull();
      expect(el.querySelector('app-livre-home-tab')).toBeNull();
      expect(button('Aplicar na TV')).toBeUndefined();
    });

    it('has the four screens, in order, with the first selected', async () => {
      await render();
      expect(qa('[role="tab"]').map((t) => t.textContent?.trim())).toEqual([
        'Home da TV',
        'Fundo',
        'Dormir',
        'Instalação',
      ]);
      expect(tab('Home da TV').getAttribute('aria-selected')).toBe('true');
      expect(tab('Fundo').getAttribute('aria-selected')).toBe('false');
      expect(tab('Fundo').getAttribute('tabindex')).toBe('-1');
      expect(q('[role="tabpanel"]').getAttribute('aria-labelledby')).toBe('livre-tab-home');
      expect(el.querySelector('app-livre-home-tab')).not.toBeNull();
    });

    it('switches the screen on touch and moves the selection with the arrow keys, Home and End', async () => {
      await render();
      await open('Fundo');
      expect(el.querySelector('app-livre-background-tab')).not.toBeNull();
      expect(el.querySelector('app-livre-home-tab')).toBeNull();

      tab('Fundo').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
      );
      await change();
      expect(tab('Dormir').getAttribute('aria-selected')).toBe('true');
      tab('Dormir').dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
      await change();
      expect(tab('Instalação').getAttribute('aria-selected')).toBe('true');
      tab('Instalação').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
      );
      await change();
      expect(tab('Home da TV').getAttribute('aria-selected')).toBe('true');
      tab('Home da TV').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }),
      );
      await change();
      expect(tab('Instalação').getAttribute('aria-selected')).toBe('true');
    });
  });

  describe('Aplicar na TV', () => {
    it('guides installation before sending any configuration to the TV', async () => {
      api.get.mockResolvedValue(view({ installed: false }));
      await render();
      expect(button('Aplicar na TV')).toBeUndefined();
      expect(button('Instalar')).toBeDefined();
      expect(api.saveConfig).not.toHaveBeenCalled();
      expect(api.apply).not.toHaveBeenCalled();
    });

    it('shows the agent notice next to the install confirmation, and nothing extra without one', async () => {
      api.get.mockResolvedValue(view({ installed: false }));
      await render();
      api.install.mockResolvedValue(
        view({ installed: true, notice: 'Restaurei o pacote com.tcl.tv; não o remova de novo.' }),
      );
      button('Instalar')!.click();
      await change();
      await change();
      expect(q('.ui-action-bar .ui-notice').textContent).toContain(
        'TV Livre instalado. Restaurei o pacote com.tcl.tv; não o remova de novo.',
      );
    });

    const chooseBeta = async () => {
      q<HTMLInputElement>('input[aria-label="Mostrar Beta na Home"]').click();
      await change();
    };

    it('stays out of the way while nothing changed, so the list uses the whole screen', async () => {
      await render();
      for (const label of ['Home da TV', 'Fundo', 'Dormir']) {
        await open(label);
        expect(el.querySelector('.ui-action-bar'), label).toBeNull();
        expect(button('Aplicar na TV'), label).toBeUndefined();
      }
    });

    it('appears with a change, on any of the screens that edit the configuration, and not on Instalação', async () => {
      await render();
      await chooseBeta();
      expect(button('Aplicar na TV')).toBeDefined();
      expect(button('Descartar')).toBeDefined();
      for (const label of ['Fundo', 'Dormir']) {
        await open(label);
        expect(button('Aplicar na TV'), label).toBeDefined();
      }
      await open('Instalação');
      expect(button('Aplicar na TV')).toBeUndefined();
    });

    it('goes away on Descartar, which puts the draft back to what is saved', async () => {
      await render();
      await chooseBeta();
      expect(qa('.app .name').map((name) => name.textContent)).toEqual(['Beta', 'Alfa', 'Gama']);
      button('Descartar')!.click();
      await change();
      expect(el.querySelector('.ui-action-bar')).toBeNull();
      expect(qa('.app .name').map((name) => name.textContent)).toEqual(['Alfa', 'Beta', 'Gama']);
      expect(api.saveConfig).not.toHaveBeenCalled();
    });

    it('saves and applies, showing the busy state and then the result', async () => {
      await render();
      await chooseBeta();
      let release!: (value: TvLivreView) => void;
      api.saveConfig.mockReturnValue(new Promise<TvLivreView>((resolve) => (release = resolve)));
      api.apply.mockResolvedValue(view({ installed: true, revision: 1 }));
      button('Aplicar na TV')!.click();
      await change();
      expect(button('Aplicando…')!.getAttribute('aria-busy')).toBe('true');
      expect(button('Aplicando…')!.disabled).toBe(true);
      release(view());
      await change();
      await change();
      expect(api.saveConfig).toHaveBeenCalledTimes(1);
      expect(api.apply).toHaveBeenCalledTimes(1);
      expect(q('.ui-action-bar .ui-notice').textContent).toContain('Aplicado na TV.');
      expect(q('.ui-action-bar .ui-notice').getAttribute('role')).toBe('status');
    });

    it('keeps the bar up while the request runs, and leaves only the result when it is done', async () => {
      await render();
      await chooseBeta();
      const saved = {
        ...DEFAULT_LIVRE_CONFIG,
        apps: {
          ...DEFAULT_LIVRE_CONFIG.apps,
          mode: 'listed' as const,
          items: ['com.exemplo.beta'],
        },
      };
      api.saveConfig.mockResolvedValue(view({ config: saved }));
      let release!: (value: TvLivreView) => void;
      api.apply.mockReturnValue(new Promise<TvLivreView>((resolve) => (release = resolve)));
      button('Aplicar na TV')!.click();
      await change();
      await change();
      // Guardar já deixou o rascunho igual ao guardado: sem a conta do pedido em andamento a barra sumiria aqui.
      expect(TestBed.inject(TvLivreStore).dirty()).toBe(false);
      expect(button('Aplicando…')).toBeDefined();
      release(view({ config: saved }));
      await change();
      await change();
      expect(button('Aplicar na TV')).toBeUndefined();
      expect(q('.ui-action-bar .ui-notice').textContent).toContain('Aplicado na TV.');
    });

    it('shows a failure as an alert, translated, and keeps the button for another try', async () => {
      await render();
      await chooseBeta();
      api.saveConfig.mockResolvedValue(view({ installed: true }));
      api.apply.mockRejectedValue(new Error('x'));
      button('Aplicar na TV')!.click();
      await change();
      await change();
      const notice = q('.ui-action-bar .ui-notice');
      expect(notice.getAttribute('role')).toBe('alert');
      expect(notice.textContent).toContain('Salvo, mas a TV não aplicou.');
      expect(button('Aplicar na TV')!.disabled).toBe(false);
      // Guardado e sem aplicar: só falta tentar de novo; não há mudança a descartar.
      expect(button('Descartar')).toBeUndefined();
      api.apply.mockResolvedValue(view());
      button('Aplicar na TV')!.click();
      await change();
      await change();
      expect(api.saveConfig).toHaveBeenCalledTimes(2);
      expect(button('Aplicar na TV')).toBeUndefined();
      expect(q('.ui-action-bar .ui-notice').textContent).toContain('Aplicado na TV.');
    });
  });

  describe('a TV that cannot be used', () => {
    it('shows only the reason, with no way to apply, when the TV is not compatible', async () => {
      api.get.mockResolvedValue(view({ supported: false }));
      await render();
      expect(q('.ui-notice.warn').textContent).toContain('Esta TV não é compatível');
      expect(button('Aplicar na TV')).toBeUndefined();
      expect(button('Tentar de Novo')).toBeDefined();
      await open('Instalação');
      expect(button('Voltar ao Original')).toBeUndefined();
      expect(button('Instalar')).toBeUndefined();
    });

    it('keeps "Voltar ao Original" on the screen, but off, when the agent is out of reach', async () => {
      api.get.mockResolvedValue(view({ available: false, supported: true }));
      await render();
      expect(q('.ui-notice.warn').textContent).toContain('está desligado');
      expect(button('Aplicar na TV')).toBeUndefined();
      await open('Instalação');
      expect(button('Voltar ao Original')!.disabled).toBe(true);
      expect(button('Atualizar')!.disabled).toBe(true);
    });

    it('reads the state again from the notice of the agent that is out of reach', async () => {
      api.get.mockResolvedValue(view({ available: false, supported: true }));
      await render();
      api.get.mockResolvedValue(view());
      button('Tentar de Novo')!.click();
      await change();
      expect(el.querySelector('.ui-notice.warn')).toBeNull();
    });
  });

  describe('Home da TV', () => {
    it('draws the preview with the clock, the date and the apps that will show, and no system name', async () => {
      await render();
      const preview = q('app-livre-preview');
      expect(preview.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe(
        'Pré-visualização da Home da TV',
      );
      expect(preview.querySelector('.time')?.textContent).toBe('21:05');
      expect(preview.querySelector('.date')?.textContent).toBe('sábado, 31 de outubro');
      // Sem escolha: todos os que não são de fábrica, por nome (a fileira também traz o círculo de Configurações).
      expect(Array.from(preview.querySelectorAll('.name')).map((name) => name.textContent)).toEqual(
        ['Alfa', 'Beta', 'Gama'],
      );
      expect(preview.textContent).not.toContain('UniOver');
      expect(preview.querySelectorAll('app-tv-app-icon')).toHaveLength(3);
    });

    it('draws the network and inputs circles and the system name when the screen offers them', async () => {
      api.get.mockResolvedValue(view({ installed: true, extended: true, launcherLevel: 2 }));
      await render();

      for (const tabName of [null, 'Fundo']) {
        if (tabName) await open(tabName);
        const preview = q('app-livre-preview');
        expect(preview.querySelector('.tile.network')).not.toBeNull();
        expect(preview.querySelector('.tile.inputs')).not.toBeNull();
        expect(preview.textContent).toContain('UniOver');
      }
    });

    it('lists every installed app, with the factory ones folded away and off', async () => {
      await render();
      const names = qa('.app .name').map((name) => name.textContent);
      expect(names).toEqual(['Alfa', 'Beta', 'Gama']);
      const fold = q<HTMLButtonElement>('.fold');
      expect(fold.getAttribute('aria-expanded')).toBe('false');
      expect(fold.textContent).toContain('De Fábrica');
      fold.click();
      await change();
      expect(qa('#livre-factory .name').map((name) => name.textContent)).toEqual(['Fábrica']);
      const factorySwitch = q<HTMLInputElement>('#livre-factory input[role="switch"]');
      expect(factorySwitch.checked).toBe(false);
    });

    it('chooses apps in order and lets the person move them with accessible buttons', async () => {
      await render();
      const toggle = (label: string) =>
        q<HTMLInputElement>(`input[aria-label="Mostrar ${label} na Home"]`);
      toggle('Gama').click();
      await change();
      toggle('Alfa').click();
      await change();
      expect(
        qa('.app .name')
          .slice(0, 2)
          .map((n) => n.textContent),
      ).toEqual(['Gama', 'Alfa']);
      expect(
        Array.from(q('app-livre-preview').querySelectorAll('.name')).map((n) => n.textContent),
      ).toEqual(['Gama', 'Alfa']);

      q<HTMLButtonElement>('button[aria-label="Subir Alfa"]').click();
      await change();
      expect(
        qa('.app .name')
          .slice(0, 2)
          .map((n) => n.textContent),
      ).toEqual(['Alfa', 'Gama']);
      expect(q<HTMLButtonElement>('button[aria-label="Subir Alfa"]').disabled).toBe(true);
      expect(q<HTMLButtonElement>('button[aria-label="Descer Gama"]').disabled).toBe(true);
      q<HTMLButtonElement>('button[aria-label="Descer Alfa"]').click();
      await change();
      expect(
        qa('.app .name')
          .slice(0, 2)
          .map((n) => n.textContent),
      ).toEqual(['Gama', 'Alfa']);
    });

    it('keeps the focus on the next switch when the person gets there before the list is drawn', async () => {
      await render();
      document.body.append(el);
      const toggle = (app: string) =>
        el.querySelector<HTMLInputElement>(`[data-package="com.exemplo.${app}"] .ui-switch`)!;
      toggle('alfa').focus();
      toggle('alfa').click();
      toggle('beta').focus();
      await change();
      expect(document.activeElement).toBe(toggle('beta'));

      // Quem não saiu do interruptor segue com ele na linha que mudou de lugar.
      toggle('beta').click();
      await change();
      expect(document.activeElement).toBe(toggle('beta'));
      el.remove();
    });

    it('leaves the focus on the last of two switches turned before the list is drawn', async () => {
      await render();
      document.body.append(el);
      const toggle = (app: string) =>
        el.querySelector<HTMLInputElement>(`[data-package="com.exemplo.${app}"] .ui-switch`)!;
      for (const app of ['alfa', 'beta']) {
        toggle(app).focus();
        toggle(app).click();
      }
      await change();
      expect(document.activeElement).toBe(toggle('beta'));
      el.remove();
    });

    it('offers "Usar os Apps do Controle" only when there are apps in the control, and copies them in order', async () => {
      tvApi.shortcuts.mockResolvedValue([
        makeShortcut(1, { package: 'com.exemplo.gama', tvLabel: 'Gama' }),
        makeShortcut(2, { package: 'com.exemplo.alfa', tvLabel: 'Alfa' }),
        makeShortcut(3, { package: 'com.exemplo.beta', tvLabel: 'Beta', enabled: false }),
      ]);
      await render();
      expect(button('Usar os Apps do Controle')!.disabled).toBe(false);
      button('Usar os Apps do Controle')!.click();
      await change();
      expect(
        qa('.app .name')
          .slice(0, 2)
          .map((name) => name.textContent),
      ).toEqual(['Gama', 'Alfa']);
      // Já são os do controle: nada mais a copiar, e a barra pede para aplicar (ou descartar).
      expect(button('Usar os Apps do Controle')!.disabled).toBe(true);
      expect(button('Aplicar na TV')).toBeDefined();
    });

    it('does not offer it while no app is pinned in the control', async () => {
      tvApi.shortcuts.mockResolvedValue([
        makeShortcut(1, { package: 'com.exemplo.alfa', tvLabel: 'Alfa', enabled: false }),
      ]);
      await render();
      expect(button('Usar os Apps do Controle')).toBeUndefined();
    });

    it('sends the chosen apps in order when applying', async () => {
      api.get.mockResolvedValue(view({ installed: true }));
      await render();
      q<HTMLInputElement>('input[aria-label="Mostrar Beta na Home"]').click();
      await change();
      api.saveConfig.mockResolvedValue(view());
      api.apply.mockResolvedValue(view());
      button('Aplicar na TV')!.click();
      await change();
      expect(api.saveConfig.mock.calls[0][0].apps).toEqual({
        mode: 'listed',
        items: ['com.exemplo.beta'],
        hidden: [],
        showFactory: false,
      });
    });
  });

  describe('Fundo', () => {
    beforeEach(async () => {
      await render();
      await open('Fundo');
    });

    it('changes the gradient in the preview when a color is picked', async () => {
      const stage = q('app-livre-preview .stage');
      expect(stage.style.background).toContain('linear-gradient');
      const first = q<HTMLInputElement>('.color input');
      first.value = '#ff0000';
      first.dispatchEvent(new Event('input', { bubbles: true }));
      await change();
      expect(q('app-livre-preview .stage').style.background).toContain('rgb(255, 0, 0)');
    });

    it('applies a ready-made combination and marks it as the chosen one', async () => {
      const presets = qa<HTMLButtonElement>('.preset');
      expect(presets.length).toBeGreaterThanOrEqual(4);
      expect(presets[0].getAttribute('aria-pressed')).toBe('true');
      presets[2].click();
      await change();
      expect(qa<HTMLButtonElement>('.preset')[2].getAttribute('aria-pressed')).toBe('true');
      expect(qa<HTMLButtonElement>('.preset')[0].getAttribute('aria-pressed')).toBe('false');
    });

    it('offers the photo instead of the colors, and says there is none yet', async () => {
      q<HTMLInputElement>('input[name="livre-wallpaper"]:not(:checked)').click();
      await change();
      expect(el.querySelector('.colors')).toBeNull();
      expect(button('Escolher Foto')).toBeDefined();
      expect(button('Remover Foto')).toBeUndefined();
      expect(q('.hint').textContent).toContain('Sem foto');
    });

    it('reduces the chosen photo, sends it, and then offers to remove it and to dim it', async () => {
      q<HTMLInputElement>('input[name="livre-wallpaper"]:not(:checked)').click();
      await change();
      const jpeg = new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' });
      reducer.mockResolvedValue({
        status: 'ok',
        blob: jpeg,
        size: { width: 8, height: 8 },
        quality: 0.8,
      });
      api.putPhoto.mockResolvedValue(undefined);
      const input = q<HTMLInputElement>('input[type="file"]');
      Object.defineProperty(input, 'files', {
        value: [new File(['png'], 'foto.png', { type: 'image/png' })],
        configurable: true,
      });
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await vi.waitFor(() => expect(api.putPhoto).toHaveBeenCalledWith(jpeg));
      await change();
      await change();
      expect(button('Remover Foto')).toBeDefined();
      expect(q('.ui-action-bar .ui-notice').textContent).toContain('Foto salva.');
      expect(el.querySelector('app-livre-preview img.photo')).not.toBeNull();
      const dim = q<HTMLInputElement>('#livre-dim');
      expect(dim.max).toBe('80');
      dim.value = '50';
      dim.dispatchEvent(new Event('input', { bubbles: true }));
      await change();
      expect(q('app-livre-preview .dim').style.opacity).toBe('0.5');
    });

    it('shows why a photo was not accepted, without sending it', async () => {
      q<HTMLInputElement>('input[name="livre-wallpaper"]:not(:checked)').click();
      await change();
      reducer.mockResolvedValue({ status: 'invalid' });
      const input = q<HTMLInputElement>('input[type="file"]');
      Object.defineProperty(input, 'files', {
        value: [new File(['x'], 'nao-e-foto.png')],
        configurable: true,
      });
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await vi.waitFor(() => expect(reducer).toHaveBeenCalled());
      await change();
      await change();
      expect(api.putPhoto).not.toHaveBeenCalled();
      expect(q('.ui-action-bar .ui-notice').textContent).toContain('Não deu para ler esta foto.');
    });
  });

  describe('Dormir', () => {
    beforeEach(async () => {
      api.get.mockResolvedValue(view({ installed: true }));
      await render();
      await open('Dormir');
    });

    it('has the big button, and says that any key wakes the TV', async () => {
      expect(button('Modo Dormir')).toBeDefined();
      expect(el.textContent).toContain('Qualquer tecla do controle acorda a TV.');
    });

    it('sends the sleep command and tells the person', async () => {
      api.sleep.mockResolvedValue(undefined);
      button('Modo Dormir')!.click();
      await change();
      await change();
      expect(api.sleep).toHaveBeenCalledTimes(1);
      expect(q('.ui-action-bar .ui-notice').textContent).toContain('Modo Dormir enviado');
    });

    const chip = (label: string) =>
      qa<HTMLButtonElement>('app-livre-sleep-time .chip').find((c) =>
        c.textContent?.trim().startsWith(label),
      )!;

    it('marks the chosen time, goes back to Só Botão on a second touch and waits for Aplicar na TV with an old launcher', async () => {
      expect(chip('Só Botão').getAttribute('aria-pressed')).toBe('true');
      chip('30 min').click();
      await change();
      expect(chip('30 min').getAttribute('aria-pressed')).toBe('true');
      expect(chip('Só Botão').getAttribute('aria-pressed')).toBe('false');
      expect(api.saveConfig).not.toHaveBeenCalled();
      expect(q('app-livre-sleep-time .status').textContent).toContain('Toque em Aplicar na TV');

      chip('30 min').click();
      await change();
      expect(chip('Só Botão').getAttribute('aria-pressed')).toBe('true');
    });

    it('lets the person type another time with the pencil, between 0 and 720', async () => {
      q<HTMLButtonElement>('app-livre-sleep-time .pencil').click();
      await change();
      const field = q<HTMLInputElement>('app-livre-sleep-time input');
      field.value = '9999';
      q<HTMLFormElement>('app-livre-sleep-time form').dispatchEvent(
        new Event('submit', { cancelable: true }),
      );
      await change();
      expect(chip('12 h').getAttribute('aria-pressed')).toBe('true');
      api.saveConfig.mockResolvedValue(view());
      api.apply.mockResolvedValue(view());
      button('Aplicar na TV')!.click();
      await change();
      expect(api.saveConfig.mock.calls[0][0].sleep).toEqual({ maxMinutes: 720 });
    });

    it('hides the pencil field again with Escape and keeps the time it had', async () => {
      q<HTMLButtonElement>('app-livre-sleep-time .pencil').click();
      await change();
      q<HTMLFormElement>('app-livre-sleep-time form').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      await change();
      expect(q('app-livre-sleep-time form')).toBeNull();
      expect(chip('Só Botão').getAttribute('aria-pressed')).toBe('true');
    });
  });

  describe('Dormir com o launcher novo', () => {
    const modern = (overrides: Partial<TvLivreView> = {}) =>
      view({ installed: true, extended: true, launcherLevel: 2, ...overrides });
    const chip = (label: string) =>
      qa<HTMLButtonElement>('app-livre-sleep-time .chip').find((c) =>
        c.textContent?.trim().startsWith(label),
      )!;

    beforeEach(async () => {
      api.get.mockResolvedValue(modern());
      await render();
      await open('Dormir');
    });

    it('saves only the time, right away, with no Aplicar and no footer notice, and the seal says the TV has it', async () => {
      api.saveConfig.mockResolvedValue(
        modern({ config: { ...DEFAULT_LIVRE_CONFIG, sleep: { maxMinutes: 60 } } }),
      );
      chip('1 h').click();
      await change();
      await change();
      expect(api.saveConfig).toHaveBeenCalledTimes(1);
      expect(api.saveConfig.mock.calls[0][0].sleep).toEqual({ maxMinutes: 60 });
      expect(api.apply).not.toHaveBeenCalled();
      expect(chip('1 h').getAttribute('aria-pressed')).toBe('true');
      expect(chip('1 h').classList).toContain('applied');
      expect(q('app-livre-sleep-time .status').textContent).toContain(
        'Vale: acorda sozinha em 1 h.',
      );
      expect(el.querySelector('.ui-action-bar .ui-notice')).toBeNull();
    });

    it('shows the time that is going out while it goes, and goes back if the server refuses', async () => {
      let release!: (value: TvLivreView) => void;
      api.saveConfig.mockReturnValue(new Promise<TvLivreView>((resolve) => (release = resolve)));
      chip('2 h').click();
      await change();
      expect(chip('2 h').classList).toContain('sending');
      expect(q('app-livre-sleep-time .status').textContent).toContain('Enviando para a TV');
      release(modern({ config: { ...DEFAULT_LIVRE_CONFIG, sleep: { maxMinutes: 120 } } }));
      await change();
      await change();
      expect(chip('2 h').classList).not.toContain('sending');

      api.saveConfig.mockRejectedValue(new HttpErrorResponse({ status: 500 }));
      chip('8 h').click();
      await change();
      await change();
      expect(chip('2 h').getAttribute('aria-pressed')).toBe('true');
      expect(chip('8 h').classList).not.toContain('applied');
      expect(q('.ui-action-bar .ui-notice').getAttribute('role')).toBe('alert');
    });
  });

  describe('Modo Dormir com o tempo guardado', () => {
    it('sends the saved time along with the Modo Dormir button', async () => {
      api.get.mockResolvedValue(
        view({
          installed: true,
          extended: true,
          launcherLevel: 2,
          config: { ...DEFAULT_LIVRE_CONFIG, sleep: { maxMinutes: 45 } },
        }),
      );
      await render();
      await open('Dormir');
      api.sleep.mockResolvedValue(undefined);
      button('Modo Dormir')!.click();
      await change();
      expect(api.sleep).toHaveBeenCalledWith(45);
      expect(el.textContent).toContain('menos volume e mídia');
    });
  });

  describe('Relógio e ícones com um launcher antigo', () => {
    it('does not offer the circles and the name to a launcher that does not know them', async () => {
      api.get.mockResolvedValue(view({ installed: true, extended: true, launcherLevel: 1 }));
      await render();
      await open('Fundo');
      const options = q('app-livre-display-options').textContent!;
      expect(options).not.toContain('Círculo Rede');
      expect(options).toContain('Relógio');
      // O Dormir é do primeiro launcher: a chave aparece para qualquer TV com o TV Livre.
      expect(options).toContain('Círculo Dormir');
    });
  });

  describe('Atualizar o launcher', () => {
    it('offers the update only when the agent read an older level', async () => {
      api.get.mockResolvedValue(view({ installed: true, extended: true, launcherLevel: 1 }));
      await render();
      expect(el.textContent).toContain('Há versão nova do TV Livre.');
      api.install.mockResolvedValue(view({ installed: true, extended: true, launcherLevel: 2 }));
      button('Atualizar')!.click();
      await change();
      await change();
      expect(api.install).toHaveBeenCalledTimes(1);
      expect(el.textContent).not.toContain('Há versão nova do TV Livre.');
      expect(q('.ui-action-bar .ui-notice').textContent).toContain('TV Livre atualizado.');
    });

    it('offers it once on Instalação, as the main action of the first step', async () => {
      api.get.mockResolvedValue(view({ installed: true, extended: true, launcherLevel: 1 }));
      await render();
      await open('Instalação');
      expect(qa('button').filter((b) => b.textContent?.trim() === 'Atualizar')).toHaveLength(1);
      expect(el.textContent).toContain('Há versão nova do TV Livre.');
      expect(qa('.ui-btn.primary').map((b) => b.textContent?.trim())).toEqual(['Atualizar']);
      api.install.mockResolvedValue(view({ installed: true, extended: true, launcherLevel: 1 }));
      button('Atualizar')!.click();
      await change();
      await change();
      // O caminho é o de atualizar: a oferta some mesmo quando o mais novo que há ainda é o antigo.
      expect(el.textContent).not.toContain('Há versão nova do TV Livre.');
      expect(el.textContent).toContain('ainda não foi publicado');
    });

    it('stops offering the update when the newest launcher that exists is still the old level', async () => {
      api.get.mockResolvedValue(view({ installed: true, extended: true, launcherLevel: 1 }));
      await render();
      api.install.mockResolvedValue(view({ installed: true, extended: true, launcherLevel: 1 }));
      button('Atualizar')!.click();
      await change();
      await change();
      expect(el.textContent).not.toContain('Há versão nova do TV Livre.');
      expect(q('.ui-action-bar .ui-notice').textContent).toContain('ainda não foi publicado');
      expect(api.install).toHaveBeenCalledTimes(1);
    });

    it('offers a newer publication even when the level is up to date, and installs only on request', async () => {
      const old = { installed: true, extended: true, launcherLevel: 2, version: '1.0.0' };
      api.get.mockResolvedValue(view({ ...old, publishedVersion: '1.0.1' }));
      await render();
      expect(el.textContent).toContain('Há versão nova do TV Livre.');
      expect(api.install).not.toHaveBeenCalled();
      api.install.mockResolvedValue(view({ ...old, version: '1.0.1', publishedVersion: '1.0.1' }));
      button('Atualizar')!.click();
      await change();
      await change();
      expect(api.install).toHaveBeenCalledTimes(1);
      expect(el.textContent).not.toContain('Há versão nova do TV Livre.');
      expect(q('.ui-action-bar .ui-notice').textContent).toContain('TV Livre atualizado.');
    });

    it.each([
      ['the published version installed', { version: '1.0.0', publishedVersion: '1.0.0' }],
      ['a newer version installed', { version: '1.1.0', publishedVersion: '1.0.0' }],
      ['an old agent that tells no publication', { version: '1.0.0' }],
      ['an up to date launcher', { launcherLevel: 2 }],
      ['an agent that cannot read the level', { launcherLevel: null }],
      ['a TV without the launcher', { installed: false, launcherLevel: 1 }],
    ])('says nothing for %s', async (_name, overrides) => {
      api.get.mockResolvedValue(view({ installed: true, extended: true, ...overrides }));
      await render();
      expect(el.textContent).not.toContain('Há versão nova do TV Livre.');
    });
  });

  describe('Aplicar sem interromper', () => {
    beforeEach(() => {
      tvApi.sendKey.mockResolvedValue(undefined);
    });

    // A barra de Aplicar só aparece com uma mudança no rascunho.
    const changeSomething = async () => {
      q<HTMLInputElement>('input[aria-label="Mostrar Beta na Home"]').click();
      await change();
    };

    it('offers Mostrar Agora na TV when the apply only saved, and the Início key shows it', async () => {
      api.get.mockResolvedValue(view({ installed: true, isHome: true, extended: true }));
      await render();
      api.saveConfig.mockResolvedValue(view({ installed: true, isHome: true, extended: true }));
      api.apply.mockResolvedValue(
        view({ installed: true, isHome: true, extended: true, applyDeferred: true }),
      );
      await changeSomething();
      button('Aplicar na TV')!.click();
      await change();
      await change();
      expect(q('.ui-action-bar').textContent).toContain('A TV mostra na próxima vez');
      button('Mostrar Agora na TV')!.click();
      await change();
      await change();
      expect(tvApi.sendKey).toHaveBeenCalledWith('HOME');
      expect(button('Mostrar Agora na TV')).toBeUndefined();
    });

    it('does not offer it when the TV Livre is not the home screen, or when the apply showed the home', async () => {
      api.get.mockResolvedValue(view({ installed: true, isHome: false, extended: true }));
      await render();
      api.saveConfig.mockResolvedValue(view({ installed: true }));
      api.apply.mockResolvedValue(view({ installed: true, extended: true, applyDeferred: true }));
      await changeSomething();
      button('Aplicar na TV')!.click();
      await change();
      await change();
      expect(button('Mostrar Agora na TV')).toBeUndefined();

      api.apply.mockResolvedValue(view({ installed: true, isHome: true, extended: true }));
      await changeSomething();
      button('Aplicar na TV')!.click();
      await change();
      await change();
      expect(q('.ui-action-bar').textContent).toContain('Aplicado na TV.');
    });

    it('lets the person say Depois and does not ask again', async () => {
      api.get.mockResolvedValue(view({ installed: true, isHome: true, extended: true }));
      await render();
      api.saveConfig.mockResolvedValue(view({ installed: true, isHome: true, extended: true }));
      api.apply.mockResolvedValue(
        view({ installed: true, isHome: true, extended: true, applyDeferred: true }),
      );
      await changeSomething();
      button('Aplicar na TV')!.click();
      await change();
      await change();
      button('Depois')!.click();
      await change();
      expect(button('Mostrar Agora na TV')).toBeUndefined();
      expect(tvApi.sendKey).not.toHaveBeenCalled();
    });
  });

  describe('Relógio e ícones', () => {
    const radio = (name: string, label: string) =>
      qa<HTMLInputElement>(`input[name="${name}"]`).find((input) =>
        input.closest('label')?.textContent?.trim().includes(label),
      )!;

    beforeEach(async () => {
      api.get.mockResolvedValue(view({ installed: true, extended: true, launcherLevel: 2 }));
      await render();
      await open('Fundo');
    });

    it('edits the clock, the icons and the circles in the draft, all going out with Aplicar na TV', async () => {
      radio('livre-clock-size', 'Pequeno').click();
      radio('livre-clock-format', '12 h').click();
      radio('livre-icons-size', 'Grandes').click();
      radio('livre-icons-names', 'No Foco').click();
      await change();
      const switches = qa<HTMLInputElement>('app-livre-display-options input[role="switch"]');
      const named = (text: string) =>
        switches.find((input) => input.closest('label')?.textContent?.includes(text))!;
      named('Mostrar os Segundos').click();
      named('Mostrar a Data').click();
      named('Círculo Rede').click();
      named('Nome do Sistema no Canto').click();
      expect(named('Círculo Dormir').checked).toBe(true);
      named('Círculo Dormir').click();
      await change();

      api.saveConfig.mockResolvedValue(view({ installed: true }));
      api.apply.mockResolvedValue(view({ installed: true }));
      button('Aplicar na TV')!.click();
      await change();
      const sent = api.saveConfig.mock.calls[0][0];
      expect(sent.clock).toEqual({
        enabled: true,
        size: 'small',
        format: '12h',
        seconds: true,
        date: false,
      });
      expect(sent.icons).toEqual({ size: 'large', labels: 'focus' });
      expect(sent.builtin).toEqual({
        settings: true,
        sleep: false,
        network: false,
        inputs: true,
        brand: false,
      });
    });

    it('hides the size and the hours when the clock is off', async () => {
      const toggle = qa<HTMLInputElement>('app-livre-display-options input[role="switch"]').find(
        (input) => input.closest('label')?.textContent?.includes('Mostrar o Relógio'),
      )!;
      toggle.click();
      await change();
      expect(el.querySelector('input[name="livre-clock-size"]')).toBeNull();
      expect(el.querySelector('input[name="livre-clock-format"]')).toBeNull();
    });
  });

  describe('Instalação', () => {
    async function openInstall(overrides: Partial<TvLivreView> = {}) {
      api.get.mockResolvedValue(view(overrides));
      await render();
      // Sem o launcher na TV a Instalação já é a tela, sem abas.
      if (overrides.installed !== false) await open('Instalação');
    }

    it('shows the state of the TV Livre in the TV', async () => {
      await openInstall({ installed: true, version: '1.2.0', isHome: false });
      const rows = qa('.status .ui-row').map((row) => row.textContent?.replace(/\s+/g, ' ').trim());
      expect(rows[0]).toContain('Versão 1.2.0');
      expect(rows[0]).toContain('Sim');
      expect(rows[1]).toContain('Não');
    });

    it('follows the safe order: install first, set as default only after it is installed', async () => {
      await openInstall({ installed: false });
      expect(button('Instalar')!.classList.contains('primary')).toBe(true);
      expect(button('Usar Como Tela Inicial')!.disabled).toBe(true);
      api.install.mockResolvedValue(view({ installed: true, version: '1.0.0' }));
      button('Instalar')!.click();
      await change();
      await change();
      expect(api.install).toHaveBeenCalledTimes(1);
      expect(el.querySelector('app-livre-home-tab')).not.toBeNull();
      await open('Instalação');
      expect(button('Usar Como Tela Inicial')!.disabled).toBe(false);
      expect(button('Usar Como Tela Inicial')!.classList.contains('primary')).toBe(true);
    });

    it('turns off the factory launcher only when asked, which starts off', async () => {
      await openInstall({ installed: true });
      const option = q<HTMLInputElement>('.option input');
      expect(option.checked).toBe(false);
      api.setHome.mockResolvedValue(view({ installed: true, isHome: true }));
      button('Usar Como Tela Inicial')!.click();
      await change();
      expect(api.setHome).toHaveBeenLastCalledWith(false);
      await change();
      expect(button('Usar Como Tela Inicial')!.disabled).toBe(true);
    });

    it('sends disableFactory when the option is on', async () => {
      await openInstall({ installed: true });
      q<HTMLInputElement>('.option input').click();
      await change();
      api.setHome.mockResolvedValue(view({ installed: true, isHome: true }));
      button('Usar Como Tela Inicial')!.click();
      await change();
      expect(api.setHome).toHaveBeenLastCalledWith(true);
    });

    it('shows the applied factory state after setting the Home', async () => {
      await openInstall({
        installed: true,
        isHome: true,
        factoryLauncher: 'com.exemplo.home/.MainActivity',
        disabledPackages: ['com.exemplo.home'],
      });
      const option = q<HTMLInputElement>('.option input');
      expect(option.checked).toBe(true);
      expect(option.disabled).toBe(true);
      expect(q('.option .hint').textContent).toContain('Já desativada');
    });

    it('always shows "Voltar ao Original" for a compatible TV, even before installing', async () => {
      await openInstall({ installed: false });
      expect(button('Voltar ao Original')).toBeDefined();
    });

    it('asks before going back to the original, and does nothing on Cancelar', async () => {
      await openInstall({ installed: true, isHome: true });
      button('Voltar ao Original')!.click();
      await change();
      expect(q('.ask').textContent).toContain('Voltar à tela de fábrica');
      expect(api.restore).not.toHaveBeenCalled();
      button('Cancelar')!.click();
      await change();
      expect(api.restore).not.toHaveBeenCalled();
      expect(el.querySelector('.ask')).toBeNull();
      expect(button('Voltar ao Original')).toBeDefined();
    });

    it('goes back to the original after the confirmation and shows the result', async () => {
      await openInstall({ installed: true, isHome: true });
      api.restore.mockResolvedValue(view({ installed: false, isHome: false }));
      button('Voltar ao Original')!.click();
      await change();
      button('Voltar ao Original')!.click();
      await change();
      await change();
      expect(api.restore).toHaveBeenCalledTimes(1);
      expect(q('.ui-notice.ok').textContent).toContain('A TV voltou ao original.');
      expect(button('Voltar ao Original')).toBeDefined();
    });

    it('shows the error of the agent, translated, and keeps the exit available', async () => {
      await openInstall({ installed: false });
      api.install.mockRejectedValue(
        new HttpErrorResponse({
          status: 502,
          error: {
            type: 'https://uniover.app/problems/command-failed',
            agentError: 'signature_mismatch',
          },
        }),
      );
      button('Instalar')!.click();
      await change();
      await change();
      expect(q('.ui-notice.bad').textContent).toContain('outra assinatura');
      expect(q('.ui-notice.bad').getAttribute('role')).toBe('alert');
      expect(button('Voltar ao Original')!.disabled).toBe(false);
    });

    it('says Atualizar, not Instalar, once a version is already on the TV', async () => {
      await openInstall({ installed: true, version: '1.2.0' });
      expect(button('Instalar')).toBeUndefined();
      expect(button('Atualizar')!.classList.contains('secondary')).toBe(true);
      expect(q('.option-title').textContent).toContain('Desativar a Tela Inicial de Fábrica');
    });

    it('asks the agent for the state of now with Verificar', async () => {
      await openInstall({ installed: true });
      api.refresh.mockResolvedValue(view({ installed: true, isHome: true }));
      button('Verificar')!.click();
      await change();
      await change();
      expect(api.refresh).toHaveBeenCalledTimes(1);
      expect(q('.status').textContent).toContain('Sim');
      expect(q('.ui-notice.ok').textContent).toContain('Estado atualizado.');
    });
  });

  it('reads the state when it opens and stops when it closes, and does not read again by itself', async () => {
    await render();
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(TestBed.inject(TvLivreStore).view()).not.toBeNull();
    fixture.destroy();
    TestBed.tick();
    await Promise.resolve();
    expect(api.get).toHaveBeenCalledTimes(1);
  });
});
