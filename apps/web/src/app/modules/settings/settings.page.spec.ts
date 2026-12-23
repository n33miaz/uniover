import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { networkProblem } from '../../core/auth/api-problem';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { INSTALL_ENV, InstallHintService } from '../../core/pwa/install-hint.service';
import { THEME_PREFERENCE_KEY } from '../../core/session/appearance.service';
import { SettingsPage } from './settings.page';

@Component({ template: '' })
class Blank {}

const OWNER = {
  id: '1',
  email: 'dono@exemplo.com',
  displayName: 'Dono da Casa',
  role: 'owner',
  displayNameConfirmed: true,
  permissions: [],
};
const GUEST = {
  id: '2',
  email: 'alice@exemplo.com',
  displayName: 'Alice',
  role: 'guest',
  displayNameConfirmed: true,
  permissions: ['module:tv', 'tv:control'],
};

describe('SettingsPage (a list of screens)', () => {
  const api = {
    refresh: vi.fn(),
    me: vi.fn(),
    // Rotas de administrador: a lista nunca as chama (os testes conferem).
    passkeys: vi.fn(),
    guests: vi.fn(),
    guestInvites: vi.fn(),
    info: vi.fn(),
  };

  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    for (const fn of Object.values(api)) fn.mockReset();
    api.refresh.mockResolvedValue({ accessToken: 't', expiresIn: 600 });
    api.me.mockResolvedValue(OWNER);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'entrar', children: [] }]),
        { provide: AuthApi, useValue: api },
      ],
    });
  });

  afterEach(() => localStorage.clear());

  async function render() {
    await TestBed.inject(AuthService).init();
    const fixture = TestBed.createComponent(SettingsPage);
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }
  const headings = (el: HTMLElement) =>
    Array.from(el.querySelectorAll('h2')).map((h) => h.textContent?.trim());
  const rows = (el: HTMLElement) =>
    Array.from(el.querySelectorAll<HTMLAnchorElement>('a.ui-row')).map((a) => ({
      title: a.querySelector('.ui-row-title')?.textContent?.trim(),
      href: a.getAttribute('href'),
    }));

  describe('the install shortcut', () => {
    const SAFARI =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

    it('sits in the Aplicativo block, above Sobre, and only when there is something to offer', async () => {
      TestBed.overrideProvider(INSTALL_ENV, { useValue: { userAgent: SAFARI } });
      TestBed.inject(InstallHintService).start();
      const { el } = await render();
      const block = el.querySelector('section[aria-labelledby="app-title"]')!;
      const row = block.querySelector('app-install-hint-row')!;
      expect(row.hasAttribute('hidden')).toBe(false);
      expect(row.querySelector('.ui-row-title')?.textContent).toBe('Adicionar à Tela de Início');
      expect(row.querySelector('.ui-row-sub')).toBeNull();
      expect(row.nextElementSibling?.querySelector('a[href="/ajustes/sobre"]')).not.toBeNull();
      expect(headings(el)).not.toContain('Aparência');
    });
  });

  describe('for the administrator', () => {
    it('lists the screens in groups: personal, administration and the app', async () => {
      const { el } = await render();
      expect(headings(el)).toEqual(['Você', 'Administração', 'Aplicativo']);
    });

    it('has a row for each screen, with only its title and where it goes', async () => {
      const { el } = await render();
      expect(rows(el)).toEqual([
        { title: 'Perfil', href: '/ajustes/perfil' },
        {
          title: 'Segurança',
          href: '/ajustes/seguranca',
        },
        {
          title: 'Pessoas e Permissões',
          href: '/ajustes/pessoas',
        },
        {
          title: 'TVs por Pessoa',
          href: '/ajustes/tvs-por-pessoa',
        },
        {
          title: 'Dispositivos',
          href: '/ajustes/dispositivos',
        },
        {
          title: 'Sistema',
          href: '/ajustes/sistema',
        },
        { title: 'Atividades', href: '/ajustes/auditoria' },
        { title: 'Tours', href: '/ajustes/tours' },
        { title: 'Sobre', href: '/ajustes/sobre' },
      ]);
    });

    it('keeps the device row with a link name that starts with its title (what the other screens look for)', async () => {
      const { el } = await render();
      const link = el.querySelector<HTMLAnchorElement>('a[href="/ajustes/dispositivos"]');
      expect(link?.textContent?.trim().startsWith('Dispositivos')).toBe(true);
    });

    it('opens the real Auditoria screen: a link in the administration group, no longer a "coming soon" card', async () => {
      const { el } = await render();
      const link = el.querySelector<HTMLAnchorElement>('a[href="/ajustes/auditoria"]')!;
      expect(link.closest('section')?.querySelector('h2')?.textContent?.trim()).toBe(
        'Administração',
      );
      expect(link.textContent?.trim().startsWith('Atividades')).toBe(true);
      expect(el.textContent).not.toContain('Em breve');
    });

    it('has a decorative icon and a chevron on each row, hidden from the screen reader', async () => {
      const { el } = await render();
      for (const link of Array.from(el.querySelectorAll('a.ui-row'))) {
        expect(
          link.querySelector('.ui-tile app-settings-glyph svg')?.getAttribute('aria-hidden'),
        ).toBe('true');
        expect(link.querySelector('.chev svg')?.getAttribute('aria-hidden')).toBe('true');
      }
    });

    it('shows only the title in each row: no subtitle', async () => {
      const { el } = await render();
      expect(el.querySelectorAll('.ui-row-sub')).toHaveLength(0);
    });

    it('offers the theme selector on top and shows the saved choice', async () => {
      localStorage.setItem(THEME_PREFERENCE_KEY, 'dark');
      const { el } = await render();
      const options = Array.from(
        el.querySelectorAll<HTMLInputElement>('app-theme-segment input[type="radio"]'),
      );
      expect(options.map((o) => o.value)).toEqual(['light', 'dark', 'auto']);
      expect(options.map((o) => o.checked)).toEqual([false, true, false]);
    });

    it('marks the row of the open screen with aria-current', async () => {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          provideRouter([
            {
              path: 'ajustes',
              children: [
                { path: '', pathMatch: 'full', component: SettingsPage },
                { path: 'perfil', component: SettingsPage },
              ],
            },
            { path: 'entrar', component: Blank },
          ]),
          { provide: AuthApi, useValue: api },
        ],
      });
      await TestBed.inject(AuthService).init();
      const harness = await RouterTestingHarness.create('/ajustes/perfil');
      const el = harness.routeNativeElement as HTMLElement;
      const current = Array.from(el.querySelectorAll('a[aria-current="page"]'));
      expect(current.map((a) => a.getAttribute('href'))).toEqual(['/ajustes/perfil']);
    });
  });

  describe('for a guest', () => {
    beforeEach(() => api.me.mockResolvedValue(GUEST));

    it('shows the personal area (with the connector download when the TV is allowed) and the app group', async () => {
      const { el } = await render();
      expect(headings(el)).toEqual(['Você', 'Aplicativo']);
      expect(rows(el)).toEqual([
        { title: 'Perfil', href: '/ajustes/perfil' },
        {
          title: 'Segurança',
          href: '/ajustes/seguranca',
        },
        {
          title: 'Dispositivos',
          href: '/ajustes/dispositivos',
        },
        { title: 'Tours', href: '/ajustes/tours' },
        { title: 'Sobre', href: '/ajustes/sobre' },
      ]);
    });

    it('shows the device row to a guest without the TV and without the PC control', async () => {
      api.me.mockResolvedValue({ ...GUEST, permissions: ['module:training'] });
      const { el } = await render();
      expect(rows(el).map((row) => row.title)).toEqual([
        'Perfil',
        'Segurança',
        'Dispositivos',
        'Tours',
        'Sobre',
      ]);
      expect(headings(el)).toEqual(['Você', 'Aplicativo']);
      expect(el.querySelector('a[href="/tv"]')).toBeNull();
    });

    it('shows the device row (connector and own-PC pairing) to a guest with only the PC control', async () => {
      api.me.mockResolvedValue({ ...GUEST, permissions: ['module:pc'] });
      const { el } = await render();
      expect(rows(el).map((row) => row.title)).toEqual([
        'Perfil',
        'Segurança',
        'Dispositivos',
        'Sobre',
      ]);
    });

    it('leaves the tours out for an account that can open none of their areas', async () => {
      api.me.mockResolvedValue({ ...GUEST, permissions: ['module:shopping'] });
      const { el } = await render();
      expect(el.querySelector('a[href="/ajustes/tours"]')).toBeNull();
    });

    it('does not even mention the administrator screens', async () => {
      const { el } = await render();
      for (const name of [
        'Pessoas e Permissões',
        'Auditoria',
        'Sistema',
        'passkeys',
        'TVs por Pessoa',
        'istórico',
      ]) {
        expect(el.textContent).not.toContain(name);
      }
      expect(el.querySelector('a[href="/ajustes/auditoria"]')).toBeNull();
      expect(el.querySelector('a[href="/ajustes/tvs-por-pessoa"]')).toBeNull();
    });
  });

  describe('while the role is unknown (session to confirm, no remembered role)', () => {
    it('shows only what is for everyone: the administrator rows wait for the role', async () => {
      api.refresh.mockRejectedValue(networkProblem());
      const { el } = await render();
      expect(rows(el).map((r) => r.title)).toEqual(['Perfil', 'Sobre']);
    });
  });

  it.each([
    ['administrator', OWNER],
    ['guest', GUEST],
  ])('makes no request of its own as %s (the list is only links)', async (_role, me) => {
    api.me.mockResolvedValue(me);
    await render();
    expect(api.passkeys).not.toHaveBeenCalled();
    expect(api.guests).not.toHaveBeenCalled();
    expect(api.guestInvites).not.toHaveBeenCalled();
    expect(api.info).not.toHaveBeenCalled();
  });
});
