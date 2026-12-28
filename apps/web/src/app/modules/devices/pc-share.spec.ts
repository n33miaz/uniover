import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { paths } from '../../core/api/generated/schema';
import { PcChoice } from '../../core/direct/pc-choice';
import { PcShare } from './pc-share';
import { PcShareApi } from './pc-share-api';

const SECRET = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcde';
const LINK = {
  id: 'l1',
  createdAt: '2026-12-25T10:00:00Z',
  expiresAt: '2026-12-27T10:00:00Z',
  scopes: ['control', 'power'],
};
const BRUNO = {
  userId: 'b',
  displayName: 'Bruno',
  scopes: ['control', 'screen'],
  since: '2026-12-25T11:00:00Z',
  lastUsedAt: null,
};
/** The routes of the owner of a PC. The others of the sharing have their callers in `pc/data/pc-routes-choice.spec.ts`. */
type OwnerRoute = Exclude<
  Extract<keyof paths, `/api/v1/pc/pcs/${string}`>,
  '/api/v1/pc/pcs/{id}/membership'
>;

describe('sharing a computer from the devices', () => {
  const api = { offered: vi.fn(), history: vi.fn() };
  let root: HTMLElement;

  const share = () => root.querySelector<HTMLAnchorElement>('a[aria-label="Compartilhar Mesa"]');
  const history = () =>
    root.querySelector<HTMLButtonElement>('button[aria-label="Ver Histórico de Mesa"]');

  async function mount(offered: boolean) {
    api.offered.mockReset().mockResolvedValue(offered);
    api.history.mockReset().mockResolvedValue([]);
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: PcShareApi, useValue: api }],
    });
    const fixture = TestBed.createComponent(PcShare);
    fixture.componentRef.setInput('pcId', 'p1');
    fixture.componentRef.setInput('name', 'Mesa');
    root = fixture.nativeElement as HTMLElement;
    const settle = async () => {
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    };
    await settle();
    return settle;
  }

  it('opens the invite of the family with this computer chosen', async () => {
    await mount(true);
    expect(share()?.textContent?.trim()).toBe('Compartilhar');
    expect(share()?.getAttribute('href')).toBe('/familia/convidar?modulo=module:pc&coisa=p1');
    expect(root.querySelector('dialog')).toBeNull();
  });

  it('offers nothing to who cannot give the computer', async () => {
    await mount(false);
    expect(api.offered).toHaveBeenCalledExactlyOnceWith('p1');
    expect(root.children).toHaveLength(0);
  });

  it('opens the history of this computer, read only then, and closes it', async () => {
    const settle = await mount(true);
    expect(api.history).not.toHaveBeenCalled();
    history()!.click();
    await settle();
    expect(api.history).toHaveBeenCalledExactlyOnceWith('p1');
    const dialog = root.querySelector('dialog')!;
    expect(dialog.querySelector('h2')?.textContent?.trim()).toBe('Histórico de Mesa');
    expect(document.activeElement).toBe(dialog.querySelector('h2'));
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    await settle();
    expect(root.querySelector('dialog')).toBeNull();
  });
});

describe('PcShareApi (computers of this account)', () => {
  const URL_LINKS = '/api/v1/pc/pcs/p1/share-links';
  let api: PcShareApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(PcShareApi);
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());

  it.each([
    [200, { items: [] }, true],
    [200, '<!doctype html>', false],
    [404, null, false],
    [403, null, false],
    [503, null, true],
  ])('offers the sharing or not (%s, %j)', async (status, body, offered) => {
    const asked = api.offered('p1');
    http.expectOne(URL_LINKS).flush(body, { status, statusText: 'x' });
    expect(await asked).toBe(offered);
  });

  it('follows the contract for links and people', async () => {
    const created = api.createLink('p1', ['control']);
    const post = http.expectOne({ method: 'POST', url: URL_LINKS });
    expect(post.request.body).toEqual({ scopes: ['control'] });
    post.flush({ id: 'l1', secret: SECRET, expiresAt: LINK.expiresAt });
    expect(await created).toEqual({ id: 'l1', secret: SECRET });

    const revoked = api.revokeLink('p1', 'l1');
    http.expectOne({ method: 'DELETE', url: `${URL_LINKS}/l1` }).flush(null);
    await revoked;

    const members = api.members('p1');
    http.expectOne('/api/v1/pc/pcs/p1/members').flush({ items: [BRUNO] });
    expect(await members).toEqual([BRUNO]);

    const changed = api.setScopes('p1', 'b', ['control', 'power']);
    const put = http.expectOne({ method: 'PUT', url: '/api/v1/pc/pcs/p1/members/b' });
    expect(put.request.body).toEqual({ scopes: ['control', 'power'] });
    put.flush({ ...BRUNO, scopes: ['control', 'power'] });
    await changed;

    const removed = api.removeMember('p1', 'b');
    http.expectOne({ method: 'DELETE', url: '/api/v1/pc/pcs/p1/members/b' }).flush(null);
    await removed;
  });

  /** A new route of the owner without a caller here does not compile. */
  const CALLERS: Record<OwnerRoute, () => unknown> = {
    '/api/v1/pc/pcs/{id}/history': () => api.history('p1'),
    '/api/v1/pc/pcs/{id}/members': () => api.members('p1'),
    '/api/v1/pc/pcs/{id}/members/{userId}': () => api.removeMember('p1', 'b'),
    '/api/v1/pc/pcs/{id}/share-links': () => api.links('p1'),
    '/api/v1/pc/pcs/{id}/share-links/{linkId}': () => api.revokeLink('p1', 'l1'),
  };

  it.each(Object.keys(CALLERS) as OwnerRoute[])('%s names its PC only in the path', (route) => {
    TestBed.inject(PcChoice).choose({ id: 'p9', name: 'Outro' });
    void CALLERS[route]();
    const ids: Record<string, string> = { id: 'p1', userId: 'b', linkId: 'l1' };
    http.expectOne(route.replace(/\{(\w+)\}/g, (_, name: string) => ids[name]));
  });
});
