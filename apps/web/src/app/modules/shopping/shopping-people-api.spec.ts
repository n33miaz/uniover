import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import {
  type CreatedGroupInvite,
  type GroupInvite,
  type ShoppingGroup,
  type ShoppingPerson,
  ShoppingPeopleApi,
} from './shopping-people-api';

const GROUP = '/api/v1/shopping/group';
const PEOPLE = '/api/v1/shopping/group/people';
const MEMBERS = '/api/v1/shopping/group/members';
const INVITES = '/api/v1/shopping/group/invites';

const person: ShoppingPerson = {
  userId: 'carla',
  name: 'Carla',
  isOwner: false,
  isMember: false,
};

describe('ShoppingPeopleApi', () => {
  let api: ShoppingPeopleApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(ShoppingPeopleApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('says who owns the group', async () => {
    const group: ShoppingGroup = { id: 'group-1', isOwner: true };
    const done = api.group();
    http.expectOne(GROUP).flush(group);
    expect(await done).toEqual(group);
  });

  it('lists the people of the group', async () => {
    const done = api.people();
    const request = http.expectOne(PEOPLE);
    expect(request.request.method).toBe('GET');
    request.flush([person]);
    expect(await done).toEqual([person]);
  });

  it('adds a member with the operation key, so a repeat does not apply twice', async () => {
    const done = api.setMember('carla', true, 'op-1');
    const request = http.expectOne(`${MEMBERS}/carla`);
    expect(request.request.method).toBe('PUT');
    expect(request.request.body).toEqual({ operationId: 'op-1', deleted: false });
    request.flush(null);
    await done;
  });

  it('removes a member with deleted true', async () => {
    const done = api.setMember('carla', false, 'op-2');
    const request = http.expectOne(`${MEMBERS}/carla`);
    expect(request.request.method).toBe('PUT');
    expect(request.request.body).toEqual({ operationId: 'op-2', deleted: true });
    request.flush(null);
    await done;
  });

  it('encodes a person id with URL characters', async () => {
    const done = api.setMember('bia@example.com', true, 'op-3');
    const request = http.expectOne((req) => req.urlWithParams === `${MEMBERS}/bia%40example.com`);
    expect(request.request.body).toEqual({ operationId: 'op-3', deleted: false });
    request.flush(null);
    await done;
  });

  it('leaves the group with the operation key', async () => {
    const done = api.leave('op-9');
    const request = http.expectOne(`${GROUP}/leave`);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ operationId: 'op-9' });
    request.flush(null);
    await done;
  });

  it('creates a one-time invite valid for seven days', async () => {
    const invite: CreatedGroupInvite = {
      id: 'i1',
      token: 'segredo',
      expiresAt: '2027-01-03T00:00:00Z',
    };
    const done = api.createInvite();
    const request = http.expectOne(`${GROUP}/invites`);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({});
    request.flush(invite);
    expect(await done).toEqual(invite);
  });

  it('lists the active invites', async () => {
    const invites: GroupInvite[] = [
      { id: 'i1', createdAt: '2026-12-20T00:00:00Z', expiresAt: '2026-12-27T00:00:00Z' },
    ];
    const done = api.invites();
    http.expectOne(INVITES).flush(invites);
    expect(await done).toEqual(invites);
  });

  it('revokes an invite by its encoded id', async () => {
    const done = api.revokeInvite('i 1');
    const request = http.expectOne((req) => req.urlWithParams === `${INVITES}/i%201/revoke`);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({});
    request.flush(null);
    await done;
  });

  it('joins the group with a token', async () => {
    const group: ShoppingGroup = { id: 'group-1', isOwner: false };
    const done = api.acceptInvite('tok-abc');
    const request = http.expectOne(`${GROUP}/invites/accept`);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ token: 'tok-abc' });
    request.flush(group);
    expect(await done).toEqual(group);
  });

  it('drops the change when the API refuses to add a member', async () => {
    const done = api.setMember('carla', true, 'op-1');
    http.expectOne(`${MEMBERS}/carla`).flush(null, { status: 409, statusText: 'conflito' });
    await expect(done).rejects.toBeDefined();
  });

  it('tells that the people could not be read when the API refuses', async () => {
    const done = api.people();
    http.expectOne(PEOPLE).flush(null, { status: 403, statusText: 'proibido' });
    await expect(done).rejects.toBeDefined();
  });

  it('rejects when there is no answer', async () => {
    const done = api.group();
    http.expectOne(GROUP).error(new ErrorEvent('sem rede'));
    await expect(done).rejects.toBeDefined();
  });
});
