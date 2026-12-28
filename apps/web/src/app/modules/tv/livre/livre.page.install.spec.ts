import { HttpErrorResponse } from '@angular/common/http';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { ClockService } from '../../../core/time/clock.service';
import { TvApi } from '../data/tv-api';
import { makeShortcut } from '../tv-test-kit';
import { TvLivreApi } from './data/livre-api';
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

describe('LivrePage installation', () => {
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
});
