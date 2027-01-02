import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { networkProblem } from '../../core/auth/api-problem';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { VacuumAvailability } from '../../core/modules/vacuum-availability';
import { INSTALL_ENV } from '../../core/pwa/install-hint.service';
import { THEME_PREFERENCE_KEY } from '../../core/session/appearance.service';
import { SessionState } from '../../core/session/session-state';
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

  const name = (row: Element) => row.querySelector('.ui-row-title')?.textContent?.trim();
  const marked = (el: HTMLElement) =>
    Array.from(el.querySelectorAll('a.ui-row'))
      .filter((row) => row.querySelector('app-admin-mark')?.textContent?.includes('Admin'))
      .map(name);
  async function type(fixture: ComponentFixture<SettingsPage>, text: string) {
    const field = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(
      'input[type="search"]',
    )!;
    field.value = text;
    field.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    fixture.detectChanges();
  }

  describe('the install entry', () => {
    const PHONE = 'Mozilla/5.0 (Linux; Android 14) Chrome/126.0.0.0 Mobile Safari/537.36';

    it.each([
      ['a browser', PHONE],
      ['the Android app', `${PHONE} UniOverApp/0.89.3`],
    ])('opens the install page from the devices group, in %s', async (_, userAgent) => {
      TestBed.overrideProvider(INSTALL_ENV, { useValue: { userAgent } });
      const { el } = await render();
      const row = el.querySelector('section[aria-labelledby="devices-title"] a[href="/instalar"]')!;
      expect(name(row)).toBe('Instalar o UniOver');
      // One entry, not two that look the same.
      expect(el.querySelector('app-install-hint-row')).toBeNull();
    });
  });

  describe('the way to connect a robot vacuum', () => {
    const connect = (el: HTMLElement) =>
      el.querySelector('section[aria-labelledby="devices-title"] a[href="/aspirador"]');

    it('is a row of the devices group while there is no robot', async () => {
      const canConnect = signal(false);
      TestBed.overrideProvider(VacuumAvailability, {
        useValue: { hasRobot: signal(false), canConnect },
      });
      const { fixture, el } = await render();
      expect(connect(el)).toBeNull();
      canConnect.set(true);
      await fixture.whenStable();
      expect(name(connect(el)!)).toBe('Conectar Aspirador');
      await type(fixture, 'robo');
      expect(rows(el)).toEqual([{ title: 'Conectar Aspirador', href: '/aspirador' }]);
    });
  });

  describe('for the administrator', () => {
    it('groups the screens by what the person wants to do', async () => {
      const { el } = await render();
      expect(headings(el)).toEqual(['Você', 'Seus Aparelhos', 'Ajuda', 'Administração']);
    });

    it('has one row for each screen, the ones of the administrator in the last group', async () => {
      const { el } = await render();
      expect(rows(el)).toEqual([
        { title: 'Perfil', href: '/ajustes/perfil' },
        { title: 'Segurança', href: '/ajustes/seguranca' },
        { title: 'Família', href: '/familia' },
        { title: 'Dispositivos', href: '/ajustes/dispositivos' },
        { title: 'Instalar o UniOver', href: '/instalar' },
        { title: 'Tours', href: '/ajustes/tours' },
        { title: 'Sobre', href: '/ajustes/sobre' },
        { title: 'Pessoas e Permissões', href: '/ajustes/pessoas' },
        { title: 'TVs por Pessoa', href: '/ajustes/tvs-por-pessoa' },
        { title: 'Sistema', href: '/ajustes/sistema' },
        { title: 'Atividades', href: '/ajustes/auditoria' },
      ]);
    });

    it('marks exactly the rows that only the administrator sees', async () => {
      const { el } = await render();
      expect(marked(el)).toEqual([
        'Pessoas e Permissões',
        'TVs por Pessoa',
        'Sistema',
        'Atividades',
      ]);
    });

    it('keeps the device row with its title as the link name (what the other screens look for)', async () => {
      const { el } = await render();
      const link = el.querySelector<HTMLAnchorElement>('a[href="/ajustes/dispositivos"]');
      expect(link?.textContent?.trim()).toBe('Dispositivos');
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

    it('offers the theme selector and shows the saved choice', async () => {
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

  describe('the search', () => {
    it('shows only what was found, with the mark and where it is, and says how many', async () => {
      const { fixture, el } = await render();
      await type(fixture, 'senha');
      expect(headings(el)).toEqual([]);
      const first = el.querySelector<HTMLAnchorElement>('.results a')!;
      expect(name(first)).toBe('Senha');
      expect(first.getAttribute('href')).toBe('/ajustes/seguranca#password-title');
      expect(first.querySelector('.ui-row-sub')?.textContent?.trim()).toBe('Segurança');
      expect(el.querySelector('[role="status"]')?.textContent).toMatch(/^\d+ resultados?$/);

      await type(fixture, 'auditoria');
      expect(marked(el)).toEqual(['Atividades']);
    });

    it('brings the list back when the field is emptied', async () => {
      const { fixture, el } = await render();
      await type(fixture, 'senha');
      await type(fixture, '');
      expect(headings(el)[0]).toBe('Você');
      expect(el.querySelector('.results')).toBeNull();
    });

    it('leaves the line of where it is out when the group has the name of the screen', async () => {
      const { fixture, el } = await render();
      await type(fixture, 'família');
      const first = el.querySelector('.results a')!;
      expect(name(first)).toBe('Família');
      expect(first.querySelector('.ui-row-sub')).toBeNull();
    });

    it('says what to do when nothing was found', async () => {
      const { fixture, el } = await render();
      await type(fixture, 'xyzzy');
      expect(el.querySelector('.empty')?.textContent).toContain('Tente outra palavra');
    });

    it('opens the first result with Enter', async () => {
      const { fixture, el } = await render();
      const go = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
      await type(fixture, 'senha');
      el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      expect(go).toHaveBeenCalledWith(['/ajustes/seguranca'], { fragment: 'password-title' });
    });

    it('does not let a guest find a screen of the administrator', async () => {
      api.me.mockResolvedValue(GUEST);
      const { fixture, el } = await render();
      for (const word of ['sistema', 'auditoria', 'siri']) {
        await type(fixture, word);
        expect(rows(el), word).toEqual([]);
      }
    });
  });

  describe('for a guest', () => {
    beforeEach(() => api.me.mockResolvedValue(GUEST));

    it('shows the personal area (with the connector download when the TV is allowed) and the app group', async () => {
      const { el } = await render();
      expect(headings(el)).toEqual(['Você', 'Seus Aparelhos', 'Ajuda']);
      expect(rows(el)).toEqual([
        { title: 'Perfil', href: '/ajustes/perfil' },
        {
          title: 'Segurança',
          href: '/ajustes/seguranca',
        },
        { title: 'Família', href: '/familia' },
        {
          title: 'Dispositivos',
          href: '/ajustes/dispositivos',
        },
        { title: 'Instalar o UniOver', href: '/instalar' },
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
        'Família',
        'Dispositivos',
        'Instalar o UniOver',
        'Tours',
        'Sobre',
      ]);
      expect(headings(el)).toEqual(['Você', 'Seus Aparelhos', 'Ajuda']);
      expect(el.querySelector('a[href="/tv"]')).toBeNull();
    });

    it('shows the device row (connector and own-PC pairing) to a guest with only the PC control', async () => {
      api.me.mockResolvedValue({ ...GUEST, permissions: ['module:pc'] });
      const { el } = await render();
      expect(rows(el).map((row) => row.title)).toEqual([
        'Perfil',
        'Segurança',
        'Família',
        'Dispositivos',
        'Instalar o UniOver',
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
      expect(el.querySelector('.ui-row app-admin-mark')).toBeNull();
      expect(el.textContent).not.toContain('Admin');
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

  describe.each([
    ['administrator', OWNER],
    ['guest', GUEST],
  ])('the theme, for the %s', (_role, me) => {
    beforeEach(() => api.me.mockResolvedValue(me));
    const firstControl = (el: HTMLElement) =>
      el.querySelector('a, button, input')?.closest('app-theme-segment');

    it('the theme is the first control of the page', async () => {
      const { el } = await render();
      expect(firstControl(el)?.id).toBe('tema');
      expect(el.querySelectorAll('app-theme-segment')).toHaveLength(1);
      expect(el.querySelector('.hint')).toBeNull();
    });

    it('and stays while searching, the same one', async () => {
      const { fixture, el } = await render();
      const before = firstControl(el);
      for (const typed of ['senha', 'xyzzy', '']) {
        await type(fixture, typed);
        expect(firstControl(el)).toBe(before);
      }
    });

    it('a row shows only its title', async () => {
      const { el } = await render();
      for (const row of Array.from(el.querySelectorAll('a.ui-row'))) {
        const mark = row.querySelector('app-admin-mark')?.textContent ?? '';
        expect(row.textContent?.replace(mark, '').trim()).toBe(name(row));
      }
    });
  });

  it('keeps the theme in place while the list loads and when it arrives', async () => {
    const session = TestBed.inject(SessionState);
    const fixture = TestBed.createComponent(SettingsPage);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const theme = el.querySelector('app-theme-segment');
    expect(session.status()).toBe('unknown');
    expect(theme?.nextElementSibling?.localName).toBe('app-settings-page-skeleton');
    expect(el.querySelector('[data-screen-ready]')).toBeNull();

    await TestBed.inject(AuthService).init();
    await fixture.whenStable();
    expect(el.querySelector('app-settings-page-skeleton')).toBeNull();
    expect(el.querySelector('app-theme-segment')).toBe(theme);
    expect(el.querySelector('[data-screen-ready="settings"]')).not.toBeNull();
  });

  it('shows no title over a group of one row with the same name, and still names the region', async () => {
    const { el } = await render();
    const family = el.querySelector('a[href="/familia"]')!.closest('section')!;
    expect(family.querySelector('h2')).toBeNull();
    expect(family.getAttribute('aria-label')).toBe('Família');
    expect(family.hasAttribute('aria-labelledby')).toBe(false);
    const you = el.querySelector('a[href="/ajustes/perfil"]')!.closest('section')!;
    expect(you.hasAttribute('aria-label')).toBe(false);
    expect(el.querySelector(`#${you.getAttribute('aria-labelledby')}`)?.textContent).toBe('Você');
  });

  it('who administers people sees only what they open, in the group of the administrator', async () => {
    api.me.mockResolvedValue({ ...GUEST, manages: ['people'] });
    const { el } = await render();
    expect(headings(el).at(-1)).toBe('Administração');
    const last = Array.from(el.querySelectorAll('section')).at(-1)!;
    expect(rows(last)).toEqual([{ title: 'Pessoas e Permissões', href: '/ajustes/pessoas' }]);
    // The mark says that only the administrator sees the row, so this account does not get it.
    expect(marked(el)).toEqual([]);
  });

  describe('the entrance', () => {
    const entering = (el: HTMLElement) => el.querySelectorAll('.ui-rise').length;

    it('plays at the first opening and not at each return', async () => {
      const first = await render();
      expect(entering(first.el)).toBeGreaterThan(4);
      first.fixture.destroy();
      const again = await render();
      expect(entering(again.el)).toBe(0);
      expect(again.el.querySelector('.fade')).toBeNull();
    });

    it('fades the results and the list when they change places, without a new entrance', async () => {
      const { fixture, el } = await render();
      await type(fixture, 'senha');
      expect(el.querySelector('.results')?.classList).toContain('fade');
      await type(fixture, '');
      expect(entering(el)).toBe(0);
      expect(el.querySelectorAll('section.fade')).toHaveLength(5);
    });
  });

  describe('while the role is unknown (session to confirm, no remembered role)', () => {
    it('shows only what is for everyone: the administrator rows wait for the role', async () => {
      api.refresh.mockRejectedValue(networkProblem());
      const { el } = await render();
      expect(rows(el).map((r) => r.title)).toEqual([
        'Perfil',
        'Família',
        'Instalar o UniOver',
        'Sobre',
      ]);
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
