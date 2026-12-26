import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { AuthService } from '../../core/auth/auth.service';
import { AccountTv, PeopleApi } from './people-api';
import { PeopleTvShare } from './people-tv-share';

describe('PeopleApi', () => {
  let api: PeopleApi;
  let http: HttpTestingController;
  const authorized = vi.fn();

  beforeEach(() => {
    authorized.mockReset().mockImplementation((call: (token: string) => unknown) => call('token'));
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: AuthService, useValue: { authorized } },
      ],
    });
    api = TestBed.inject(PeopleApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it.each([
    ['gives', true, ['a', 'joined-by-link', 'g1']],
    ['takes', false, ['a', 'joined-by-link']],
  ])(
    '%s a TV on the list the server has now, read again after the confirmation',
    async (_, uses, sent) => {
      // What the session does with a refusal that asks for the passkey: confirm and repeat the whole call.
      authorized.mockImplementation((call: (token: string) => Promise<unknown>) =>
        call('before').catch(() => call('after')),
      );
      const url = '/api/v1/tv/tvs/t1/members';
      const settle = () => new Promise((resolve) => setTimeout(resolve));
      const before = uses ? ['a'] : ['a', 'g1'];
      const changed = api.setTvMember('t1', 'g1', uses);
      http.expectOne({ method: 'GET', url }).flush({ userIds: before, members: [] });
      await settle();
      http.expectOne({ method: 'PUT', url }).flush({}, { status: 403, statusText: 'Forbidden' });
      await settle();
      http
        .expectOne({ method: 'GET', url })
        .flush({ userIds: [...before, 'joined-by-link'], members: [] });
      await settle();
      const put = http.expectOne({ method: 'PUT', url });
      expect(put.request.body).toEqual({ userIds: sent });
      put.flush({ userIds: sent, members: [] });
      await changed;
    },
  );

  it('creates the invite with the name and the explicit list of permissions', async () => {
    const created = api.createInvite('Raphael', ['module:training']);
    const request = http.expectOne('/api/v1/identity/guest-invites');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({
      displayName: 'Raphael',
      permissions: ['module:training'],
    });
    request.flush({
      id: 'i1',
      displayName: 'Raphael',
      token: 'segredo',
      expiresAt: '2026-10-23T12:00:00Z',
      permissions: ['module:training'],
    });
    expect((await created).token).toBe('segredo');
  });

  it('sends the TVs to share only when there is one', async () => {
    const created = api.createInvite('Raphael', ['module:tv'], ['tv-1']);
    const request = http.expectOne('/api/v1/identity/guest-invites');
    expect(request.request.body).toEqual({
      displayName: 'Raphael',
      permissions: ['module:tv'],
      tvIds: ['tv-1'],
    });
    request.flush({});
    await created;
  });

  it('without the word of the API, knows whose each TV is from who paired its computer, even a removed one', async () => {
    const done = api.tvs();
    http.expectOne('/api/v1/tv/tvs').flush({
      items: [
        { id: 't1', name: 'Sala', isDefault: true, agentSlug: 'mine' },
        { id: 't2', name: 'Quarto', isDefault: false, agentSlug: 'mine-removed' },
        { id: 't3', name: 'Casa da Bia', isDefault: false, agentSlug: 'other' },
        { id: 't4', name: 'Solta', isDefault: false, agentSlug: null },
      ],
    });
    const agents = await vi.waitFor(() => http.expectOne('/api/v1/devices/agents'));
    agents.flush([
      { slug: 'mine', own: true, revoked: false },
      { slug: 'mine-removed', own: true, revoked: true },
      { slug: 'other', own: false, revoked: false },
    ]);
    expect((await done).map((tv) => [tv.id, tv.own])).toEqual([
      ['t1', true],
      ['t2', true],
      ['t3', false],
      ['t4', false],
    ]);
  });

  it('takes the word of the API on whose each TV is, with or without a computer, and asks nothing else', async () => {
    const done = api.tvs();
    http.expectOne('/api/v1/tv/tvs').flush({
      items: [
        { id: 't1', name: 'Sala', isDefault: true, agentSlug: 'mine', isOwner: true },
        {
          id: 't2',
          name: 'Quarto',
          isDefault: false,
          agentSlug: null,
          isOwner: true,
          appOnly: true,
        },
        {
          id: 't3',
          name: 'Casa da Bia',
          isDefault: false,
          agentSlug: null,
          isOwner: false,
          appOnly: true,
        },
      ],
    });
    const tvs = await done;
    http.expectNone('/api/v1/devices/agents');
    expect(tvs.map((tv) => [tv.id, tv.own, tv.appOnly === true])).toEqual([
      ['t1', true, false],
      ['t2', true, true],
      ['t3', false, true],
    ]);
  });

  it('sends the whole list when changing the permissions of a guest, and returns the guest as it ended up', async () => {
    const done = api.setPermissions('g 1', ['module:tv', 'tv:control']);
    const request = http.expectOne('/api/v1/identity/guests/g%201/permissions');
    expect(request.request.method).toBe('PUT');
    expect(request.request.body).toEqual({ permissions: ['module:tv', 'tv:control'] });
    request.flush({
      id: 'g 1',
      displayName: 'Bia',
      email: 'bia@exemplo.com',
      createdAt: '2026-10-19T15:00:00Z',
      disabledAt: null,
      permissions: ['module:tv', 'tv:control'],
    });
    expect((await done).permissions).toEqual(['module:tv', 'tv:control']);
  });

  it('does not share the list it was given with the request body', async () => {
    const list = ['module:training'];
    const done = api.setPermissions('g1', list);
    const request = http.expectOne('/api/v1/identity/guests/g1/permissions');
    list.push('module:tv');
    expect(request.request.body).toEqual({ permissions: ['module:training'] });
    request.flush({});
    await done;
  });

  describe('the time of use', () => {
    const TIME = { timeZone: 'UTC', lastActivityAt: null, modules: [], devices: [] };

    it('reads it for a person and for the own account', async () => {
      const person = api.time('g 1');
      http.expectOne('/api/v1/identity/guests/g%201/usage').flush(TIME);
      expect(await person).toEqual(TIME);
      const mine = api.myUsage();
      http.expectOne('/api/v1/identity/me/usage').flush(TIME);
      expect(await mine).toEqual(TIME);
    });

    it('sends the complete list of limits', async () => {
      const modules = [{ module: 'module:tv', days: [{ day: 'monday', minutes: 60 }] }];
      const done = api.setLimits('g1', modules);
      const request = http.expectOne('/api/v1/identity/guests/g1/limits');
      expect(request.request.method).toBe('PUT');
      expect(request.request.body).toEqual({ modules });
      request.flush(TIME);
      await done;
    });

    it('gives more minutes with a key of its own, so that a repeat does not add twice', async () => {
      const done = api.giveMinutes('g1', 'module:tv', 30);
      const request = http.expectOne('/api/v1/identity/guests/g1/extra-minutes');
      expect(request.request.method).toBe('POST');
      expect(request.request.body).toEqual({ module: 'module:tv', minutes: 30 });
      expect(request.request.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
      request.flush(TIME);
      await done;
    });

    it.each([
      [true, 'POST'],
      [false, 'DELETE'],
    ])('gives or takes the power over people (%s)', async (manages, method) => {
      const done = api.setPeopleManager('g1', manages);
      const request = http.expectOne('/api/v1/identity/guests/g1/people-manager');
      expect(request.request.method).toBe(method);
      request.flush(null);
      await done;
    });
  });
});

describe('PeopleTvShare', () => {
  const APP_ONLY = 'Esta TV funciona só pelo app Android, num celular na mesma rede que ela.';
  const SALA: AccountTv = { id: 't1', name: 'Sala', isDefault: true, own: true };
  const QUARTO: AccountTv = {
    id: 't2',
    name: 'Quarto',
    isDefault: false,
    own: true,
    appOnly: true,
  };

  function rows(tvs: readonly AccountTv[]): string[] {
    const fixture = TestBed.createComponent(PeopleTvShare);
    fixture.componentRef.setInput('tvs', tvs);
    fixture.componentRef.setInput('shared', []);
    fixture.detectChanges();
    const labels = (fixture.nativeElement as HTMLElement).querySelectorAll('label');
    return Array.from(labels, (label) => label.textContent.replace(/\s+/g, ' ').trim());
  }

  it('says what a single TV without a computer needs', () => {
    expect(rows([QUARTO])).toEqual([expect.stringContaining(APP_ONLY)]);
    expect(rows([SALA])).toEqual([expect.not.stringContaining(APP_ONLY)]);
  });

  it('says it in the list only on the TV without a computer', () => {
    expect(rows([SALA, QUARTO])).toEqual(['Sala', expect.stringContaining(APP_ONLY)]);
  });
});
