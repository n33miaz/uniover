import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { SessionState, SessionUser } from '../session/session-state';
import { TvPermissionHost } from './tv-permission-host';
import { TV_PERMISSION_DISMISSED_KEY, TvPermissionService } from './tv-permission.service';

const RAPHAEL: SessionUser = {
  id: '0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e9f',
  email: 'r@exemplo.com',
  displayName: 'Raphael',
  role: 'guest',
  permissions: ['module:tv', 'tv:control'],
};

describe('TvPermissionHost', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    sessionStorage.removeItem(TV_PERMISSION_DISMISSED_KEY);
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    document.querySelectorAll('dialog[open]').forEach((d) => d.remove());
    sessionStorage.removeItem(TV_PERMISSION_DISMISSED_KEY);
    http.verify();
  });

  function mount(user: SessionUser | null) {
    const session = TestBed.inject(SessionState);
    session.setToken('t', 600);
    if (user) session.setUser(user);
    const fixture = TestBed.createComponent(TvPermissionHost);
    fixture.detectChanges();
    const settle = async () => {
      await fixture.whenStable();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    return { fixture, el: fixture.nativeElement as HTMLElement, session, settle };
  }

  it('opens the sheet right away when a TV of the account needs the accept', async () => {
    const { el, settle } = mount(RAPHAEL);
    http.expectOne('/api/v1/tv/permission').flush({ items: [{ tvId: 'tv-2', name: 'Raphael' }] });
    await settle();
    expect(el.querySelector('dialog')?.hasAttribute('open')).toBe(true);
    expect(el.querySelector('h2')?.textContent?.trim()).toBe('Permissão da TV');
  });

  it('draws nothing when no TV needs the accept', async () => {
    const { el, settle } = mount(RAPHAEL);
    http.expectOne('/api/v1/tv/permission').flush({ items: [] });
    await settle();
    expect(el.querySelector('dialog')).toBeNull();
  });

  /** The whole way of the API for one request, with the accept already given when the sheet reads it. */
  async function openAgain(byTap: boolean) {
    const view = mount(RAPHAEL);
    const permission = TestBed.inject(TvPermissionService);
    http.expectOne('/api/v1/tv/permission').flush({ items: [{ tvId: 'tv-2', name: 'Raphael' }] });
    await view.settle();
    permission.dismiss('tv-2');
    await view.settle();
    permission.reopen('tv-2', byTap);
    await view.settle();
    return { ...view, permission };
  }
  const lease = () => http.match((r) => r.url === '/api/v1/tv/permission/lease');
  const request = () => http.match((r) => r.url === '/api/v1/tv/permission/request');

  it('the tap on the notice sends one request, with no second tap', async () => {
    const { el, settle, permission } = await openAgain(true);
    expect(el.querySelector('h2')?.textContent?.trim()).toBe('Aceite na TV');
    const [opened, ...others] = lease();
    expect(others).toEqual([]);
    expect(request()).toEqual([]);
    opened.flush({ supported: false, seconds: 0 });
    const sent: unknown[] = [];
    await vi.waitFor(() => {
      sent.push(...request());
      expect(sent).toHaveLength(1);
    });
    await settle();
    expect(request()).toEqual([]);
    expect(permission.tapped()).toBeNull();
    el.querySelector<HTMLButtonElement>('.footer button')!.click();
    await settle();
    permission.reopen('tv-2');
    await settle();
    expect(lease()).toEqual([]);
    expect(request()).toEqual([]);
  });

  describe('a request that waits for the TV', () => {
    const KEY = `uniover.tv.waiting.${RAPHAEL.id}`;
    const keep = (until: number) =>
      localStorage.setItem(KEY, JSON.stringify([{ tvId: 'tv-9', name: 'Sala', until }]));
    const title = (el: HTMLElement) => el.querySelector('h2')?.textContent?.trim();
    afterEach(() => localStorage.removeItem(KEY));

    it('reaches the TV by itself after the app opens again, and ends with Pronto', async () => {
      keep(Date.now() + 60_000);
      const { el, settle } = mount(RAPHAEL);
      const lists = http.match('/api/v1/tv/permission');
      expect(lists).toHaveLength(2);
      for (const list of lists) list.flush({ items: [] });
      await settle();
      expect(title(el)).toBe('Esperando a TV Ligar');
      await vi.waitFor(() =>
        http.expectOne('/api/v1/tv/state?tvId=tv-9').flush({ connection: 'not_paired' }),
      );
      await vi.waitFor(() => {
        const [opened] = lease();
        expect(opened).toBeDefined();
        opened.flush({ supported: false, seconds: 0 });
      });
      await vi.waitFor(() => {
        const [sent] = request();
        expect(sent).toBeDefined();
        sent.flush({ ok: true });
      });
      await vi.waitFor(async () => {
        await settle();
        expect(title(el)).toBe('Aceite na TV');
      });
      expect(el.querySelector('.tv-name')?.textContent?.trim()).toBe('Sala');
      expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual([]);
      expect(request()).toEqual([]);
    });

    it('says when one ended, and never sends it', async () => {
      keep(Date.now() - 1);
      const { el, settle } = mount(RAPHAEL);
      http.expectOne('/api/v1/tv/permission').flush({ items: [] });
      await settle();
      expect(title(el)).toBe('O Pedido Venceu');
      el.querySelector<HTMLButtonElement>('.footer button')!.click();
      await settle();
      expect(el.querySelector('dialog')).toBeNull();
      expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual([]);
    });
  });

  it('a sheet that opens for another reason waits for Pedir Agora', async () => {
    const { el } = await openAgain(false);
    expect(el.querySelector('h2')?.textContent?.trim()).toBe('Permissão da TV');
    expect(lease()).toEqual([]);
    expect(request()).toEqual([]);
  });

  it('does not even ask for an account without the TV module', async () => {
    const { el, settle } = mount({ ...RAPHAEL, permissions: ['module:training'] });
    await settle();
    http.expectNone('/api/v1/tv/permission');
    expect(el.querySelector('dialog')).toBeNull();
  });

  it('does not ask before the session is confirmed', async () => {
    const fixture = TestBed.createComponent(TvPermissionHost);
    fixture.detectChanges();
    await fixture.whenStable();
    http.expectNone('/api/v1/tv/permission');
  });

  it('a server error never traps the person', async () => {
    const { el, settle } = mount(RAPHAEL);
    http.expectOne('/api/v1/tv/permission').flush({}, { status: 500, statusText: 'x' });
    await settle();
    expect(el.querySelector('dialog')).toBeNull();
  });

  it('Depois hides it for this visit and does not ask again on its own', async () => {
    const { el, settle } = mount(RAPHAEL);
    http.expectOne('/api/v1/tv/permission').flush({ items: [{ tvId: 'tv-2', name: 'Raphael' }] });
    await settle();
    const later = Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === 'Depois',
    )!;
    later.click();
    await settle();
    expect(el.querySelector('dialog')).toBeNull();
    http.expectNone('/api/v1/tv/permission');
    expect(TestBed.inject(TvPermissionService).current()).toBeNull();
  });

  it('reads once per account, not on every change of the session', async () => {
    const { session, settle } = mount(RAPHAEL);
    http.expectOne('/api/v1/tv/permission').flush({ items: [] });
    await settle();
    session.setUser({ ...RAPHAEL, displayName: 'Raphael M.' });
    await settle();
    http.expectNone('/api/v1/tv/permission');
  });
});
