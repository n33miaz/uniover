import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ApiProblem } from '../../core/auth/api-problem';
import { FamilyApi, familyError } from './family-api';

const BASE = '/api/v1/identity/household';

describe('FamilyApi', () => {
  let api: FamilyApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(FamilyApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('gets the account households and available things from their routes', async () => {
    const families = api.families();
    const familyRequest = http.expectOne(BASE);
    expect(familyRequest.request.method).toBe('GET');
    const households = { own: null, others: [] };
    familyRequest.flush(households);
    await expect(families).resolves.toEqual(households);

    const things = api.things();
    const thingsRequest = http.expectOne(`${BASE}/things`);
    expect(thingsRequest.request.method).toBe('GET');
    const offers = [{ module: 'module:tv', scopes: ['control'], things: [] }];
    thingsRequest.flush(offers);
    await expect(things).resolves.toEqual(offers);
  });

  it('creates a household and saves shares with the expected payloads', async () => {
    const created = api.create('Home');
    const createRequest = http.expectOne(BASE);
    expect(createRequest.request.method).toBe('POST');
    expect(createRequest.request.body).toEqual({ name: 'Home' });
    const household = { id: 'h1', members: [], name: 'Home', role: 'owner', shares: null };
    createRequest.flush(household);
    await expect(created).resolves.toEqual(household);

    const shares = [{ module: 'module:tv', itemId: null, scopes: ['control'] }];
    const saved = api.setShares(shares);
    const sharesRequest = http.expectOne(`${BASE}/shares`);
    expect(sharesRequest.request.method).toBe('PUT');
    expect(sharesRequest.request.body).toEqual({ shares });
    sharesRequest.flush(household);
    await expect(saved).resolves.toEqual(household);
  });

  it('creates and lists invites, preserving the request and response bodies', async () => {
    const body = { kind: 'guest', length: 'week', shares: null };
    const created = api.invite(body);
    const createRequest = http.expectOne(`${BASE}/invites`);
    expect(createRequest.request.method).toBe('POST');
    expect(createRequest.request.body).toEqual(body);
    const invite = { id: 'i1', token: 'secret', expiresAt: '2026-12-31T00:00:00Z' };
    createRequest.flush(invite);
    await expect(created).resolves.toEqual(invite);

    const listed = api.invites();
    const listRequest = http.expectOne(`${BASE}/invites`);
    expect(listRequest.request.method).toBe('GET');
    const invites = [
      {
        id: 'i1',
        createdAt: '2026-12-30T00:00:00Z',
        expiresAt: invite.expiresAt,
        kind: 'guest',
        length: 'week',
      },
    ];
    listRequest.flush(invites);
    await expect(listed).resolves.toEqual(invites);
  });

  it('posts a null body to revoke an encoded invite id', async () => {
    const done = api.revokeInvite('id/with space');
    const request = http.expectOne(`${BASE}/invites/id%2Fwith%20space/revoke`);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toBeNull();
    request.flush(null);
    await expect(done).resolves.toBeNull();
  });

  it('updates an encoded member id with the supplied member body', async () => {
    const body = { kind: 'guest', length: null, shares: [] };
    const done = api.change('user/id', body);
    const request = http.expectOne(`${BASE}/members/user%2Fid`);
    expect(request.request.method).toBe('PUT');
    expect(request.request.body).toEqual(body);
    request.flush({ updated: true });
    await expect(done).resolves.toEqual({ updated: true });
  });

  it.each(['extend', 'pause', 'resume', 'remove'] as const)(
    'posts a null body to the %s member action',
    async (action) => {
      const done = api.act('user/id', action);
      const request = http.expectOne(`${BASE}/members/user%2Fid/${action}`);
      expect(request.request.method).toBe('POST');
      expect(request.request.body).toBeNull();
      request.flush(null);
      await expect(done).resolves.toBeNull();
    },
  );

  it('posts a null body to leave an encoded household', async () => {
    const done = api.leave('household/id');
    const request = http.expectOne(`${BASE}/household%2Fid/leave`);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toBeNull();
    request.flush(null);
    await expect(done).resolves.toBeNull();
  });

  it('passes a rejected request on so it can be put into words', async () => {
    const done = api.create('Home').then(() => 'created', familyError);
    http
      .expectOne(BASE)
      .flush(
        { type: 'https://uniover.app/problems/household-full', title: 'Full' },
        { status: 409, statusText: 'Conflict' },
      );
    await expect(done).resolves.toBe('A família já está completa.');
  });
});

describe('familyError', () => {
  it.each([
    ['step-up-required', 'Faltou a confirmação. Nada mudou.'],
    ['invalid-password', 'Senha incorreta. Confira e tente de novo.'],
    ['login-locked', 'Muitas tentativas erradas. Espere um pouco.'],
    ['household-extend-limit', 'O prazo já está no máximo. Escolha outro prazo.'],
    ['household-full', 'A família já está completa.'],
    ['household-too-many-shares', 'Há coisas demais na família. Tire alguma antes.'],
    ['too-many-invites', 'Há links demais esperando. Cancele um.'],
  ])('maps %s to its user message', (kind, message) => {
    expect(familyError(new ApiProblem(409, kind, 'API error'))).toBe(message);
  });

  it('uses the offline message only for a network problem', () => {
    expect(familyError(new ApiProblem(0, 'network', 'Offline'))).toBe(
      'Sem sinal. Tente de novo quando voltar.',
    );
    expect(familyError(new ApiProblem(500, 'unknown', 'Failed'))).toBe(
      'Não deu certo. Tente de novo.',
    );
    expect(familyError(new Error('Failed'))).toBe('Não deu certo. Tente de novo.');
  });
});
