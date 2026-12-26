import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { paths } from '../../core/api/generated/schema';
import { ApiProblem, networkProblem } from '../../core/auth/api-problem';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { PcChoice } from '../../core/direct/pc-choice';
import { SessionState } from '../../core/session/session-state';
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
const needsPassword = () =>
  new ApiProblem(403, 'step-up-required', 'x', 'step_up_required', 'devices.pair-self');

describe('sharing a computer from the devices', () => {
  const api = {
    offered: vi.fn(),
    links: vi.fn(),
    members: vi.fn(),
    createLink: vi.fn(),
    revokeLink: vi.fn(),
    setScopes: vi.fn(),
    removeMember: vi.fn(),
    history: vi.fn(),
  };
  const stepUpWithPassword = vi.fn();
  let fixture: ReturnType<typeof TestBed.createComponent<PcShare>>;

  const root = () => fixture.nativeElement as HTMLElement;
  const button = (label: string) =>
    [...root().querySelectorAll('button')].find((item) => item.textContent?.trim() === label);
  const toggles = (within: string) => [
    ...root().querySelectorAll<HTMLInputElement>(`${within} input[role="switch"]`),
  ];
  const settle = async () => {
    for (let round = 0; round < 3; round++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
  };
  const press = async (label: string) => {
    button(label)!.click();
    await settle();
  };
  const mount = async () => {
    TestBed.configureTestingModule({
      providers: [
        { provide: PcShareApi, useValue: api },
        { provide: AuthApi, useValue: { stepUpWithPassword } },
        {
          provide: AuthService,
          useValue: { authorized: (call: (token: string) => unknown) => call('token') },
        },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: 'me',
      email: 'me@example.com',
      displayName: 'Alice',
      role: 'guest',
    });
    fixture = TestBed.createComponent(PcShare);
    fixture.componentRef.setInput('pcId', 'p1');
    fixture.componentRef.setInput('name', 'Mesa');
    await settle();
  };
  const open = async () => {
    await mount();
    await press('Compartilhar');
  };

  beforeEach(() => {
    vi.resetAllMocks();
    api.offered.mockResolvedValue(true);
    api.links.mockResolvedValue([LINK]);
    // A new list at each read, like the answers of the API.
    api.members.mockImplementation(() => Promise.resolve([BRUNO]));
    api.createLink.mockResolvedValue({ id: 'l2', secret: SECRET });
    api.history.mockResolvedValue([]);
    stepUpWithPassword.mockResolvedValue({});
  });

  it('has no entry while the API does not share computers', async () => {
    api.offered.mockResolvedValue(false);
    await mount();
    expect(button('Compartilhar')).toBeUndefined();
  });

  it('starts with only the control, and the link carries what was picked', async () => {
    await open();
    const [screen, power] = toggles('section:first-of-type');
    expect([screen.checked, power.checked]).toEqual([false, false]);
    power.click();
    await press('Criar Link');
    expect(api.createLink).toHaveBeenCalledWith('p1', ['control', 'power']);
    const link = new URL(root().querySelector<HTMLInputElement>('input[readonly]')!.value);
    expect([link.pathname, link.search]).toEqual(['/pc/convite', '']);
    const [secret, about] = link.hash.slice(1).split('.');
    expect(secret).toBe(SECRET);
    expect(JSON.parse(atob(about))).toEqual({
      pc: 'Mesa',
      owner: 'Alice',
      scopes: ['control', 'power'],
    });
  });

  it('shows the links that wait with what they allow, and cancels one', async () => {
    await open();
    expect(root().querySelector('.links li')?.textContent).toContain(
      'Controlar, desligar e reiniciar',
    );
    await press('Cancelar');
    expect(api.revokeLink).toHaveBeenCalledWith('p1', 'l1');
  });

  it('takes the new link off the screen when it is cancelled, and only then', async () => {
    api.links.mockResolvedValue([LINK, { ...LINK, id: 'l2' }]);
    await open();
    await press('Criar Link');
    const cancel = (index: number) =>
      root().querySelectorAll<HTMLButtonElement>('.links li button')[index].click();
    cancel(0);
    await settle();
    expect(root().querySelector('input[readonly]')).not.toBeNull();
    cancel(1);
    await settle();
    expect(api.revokeLink).toHaveBeenLastCalledWith('p1', 'l2');
    expect(root().querySelector('input[readonly]')).toBeNull();
  });

  it('reads the lists again when the person had already left', async () => {
    const gone = new ApiProblem(404, 'not-found', 'x');
    await open();
    api.members.mockResolvedValue([]);
    api.removeMember.mockRejectedValue(gone);
    await press('Remover Acesso');
    await press('Remover Acesso');
    expect(root().querySelector('.members')?.textContent).toContain('Só você.');
    expect(root().querySelector('[role="alert"]')).toBeNull();
  });

  it('takes off the screen a new link that was already gone', async () => {
    api.links.mockResolvedValue([{ ...LINK, id: 'l2' }]);
    api.revokeLink.mockRejectedValue(new ApiProblem(404, 'not-found', 'x'));
    await open();
    await press('Criar Link');
    await press('Cancelar');
    expect(root().querySelector('input[readonly]')).toBeNull();
    expect(root().querySelector('[role="alert"]')).toBeNull();
  });

  it('drops a person who had left when a change is refused for it', async () => {
    await open();
    api.members.mockResolvedValue([]);
    api.setScopes.mockRejectedValue(new ApiProblem(404, 'not-found', 'x'));
    toggles('.members')[1].click();
    await settle();
    expect(root().querySelector('.members')?.textContent).toContain('Só você.');
    expect(root().querySelector('[role="alert"]')).toBeNull();
  });

  it('changes what a person can do, and shows what is true when it fails', async () => {
    await open();
    const [screen, power] = toggles('.members');
    expect([screen.checked, power.checked]).toEqual([true, false]);
    api.setScopes.mockRejectedValueOnce(networkProblem());
    power.click();
    await settle();
    expect(api.setScopes).toHaveBeenCalledWith('p1', 'b', ['control', 'screen', 'power']);
    expect(power.checked).toBe(false);
    expect(root().querySelector('[role="alert"]')?.textContent).toContain('Sem sinal');

    api.members.mockResolvedValue([{ ...BRUNO, scopes: ['control'] }]);
    screen.click();
    await settle();
    expect(api.setScopes).toHaveBeenLastCalledWith('p1', 'b', ['control']);
    expect(screen.checked).toBe(false);
  });

  it('asks once before removing a person', async () => {
    await open();
    await press('Remover Acesso');
    expect(api.removeMember).not.toHaveBeenCalled();
    expect(root().querySelector('.question')?.textContent).toContain('Remover o acesso?');
    api.members.mockResolvedValue([]);
    await press('Remover Acesso');
    expect(api.removeMember).toHaveBeenCalledExactlyOnceWith('p1', 'b');
    expect(root().querySelector('.members')?.textContent).toContain('Só você.');
  });

  it('tells what happened on the computer only when asked, in the words of the activities', async () => {
    const step = {
      at: '2026-12-25T12:00:00Z',
      outcome: 'success',
      memberId: null,
      memberName: null,
    };
    api.history.mockResolvedValue([
      {
        ...step,
        action: 'pc_member_changed',
        userId: 'me',
        displayName: 'Alice',
        memberId: 'b',
        memberName: 'Bruno',
      },
      { ...step, action: 'pc_lock', userId: 'b', displayName: 'Bruno' },
      { ...step, action: 'pc_new_thing', userId: 'x', displayName: '' },
    ]);
    await open();
    expect(api.history).not.toHaveBeenCalled();
    await press('Ver Histórico');
    expect(api.history).toHaveBeenCalledExactlyOnceWith('p1');
    const rows = [...root().querySelectorAll('app-pc-share-history li')].map((row) => [
      row.querySelector('.ui-row-title')?.textContent?.trim(),
      row.querySelector('.ui-row-sub')?.textContent?.trim().split(' · ')[0],
    ]);
    expect(rows).toEqual([
      ['Acesso da pessoa ao computador alterado: Bruno', 'Alice'],
      ['PC bloqueado', 'Bruno'],
      ['Outra ação', 'Conta sem nome'],
    ]);

    await press('Cancelar');
    expect(api.history).toHaveBeenCalledTimes(2);
  });

  it('says that the history is empty, or that it did not come and can be asked again', async () => {
    api.history.mockRejectedValueOnce(networkProblem());
    await open();
    await press('Ver Histórico');
    const history = () => root().querySelector('app-pc-share-history')!;
    expect(history().querySelector('[role="alert"]')?.textContent).toContain('Não deu para ver');
    await press('Tentar de Novo');
    expect(history().querySelector('[role="alert"]')).toBeNull();
    expect(history().textContent).toContain('Nada ainda.');
  });

  it('asks the password when the API wants it, then repeats what was asked', async () => {
    api.createLink.mockRejectedValueOnce(needsPassword());
    await open();
    await press('Criar Link');
    const field = root().querySelector<HTMLInputElement>('input[type="password"]')!;
    field.value = 'minha senha';
    field.dispatchEvent(new Event('input'));
    await settle();
    await press('Confirmar');
    expect(stepUpWithPassword).toHaveBeenCalledWith('token', 'devices.pair-self', 'minha senha');
    expect(api.createLink).toHaveBeenCalledTimes(2);
    expect(root().querySelector('input[readonly]')).not.toBeNull();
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
