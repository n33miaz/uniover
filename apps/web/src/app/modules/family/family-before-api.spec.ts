import {
  HttpErrorResponse,
  HttpInterceptorFn,
  HttpRequest,
  HttpResponse,
  provideHttpClient,
  withInterceptors,
} from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it } from 'vitest';
import { APP_CONFIG } from '../../core/config/app-config';
import { isUuid } from '../../core/offline-queue/uuid-v7';
import { SessionState } from '../../core/session/session-state';
import { FamilyBeforeApi, JOINED, OldUse } from './family-before-api';

const API = `${APP_CONFIG.apiBase}/v1/`;
const ME = 'me';
const BIA = 'bia';
const CAIO = 'caio';
const LIST_NAME = 'Lista de compras';
const LATER = '2027-01-01T12:00:00Z';

const TV_PEOPLE = 'tv/tvs/tv-1/members';
const PC_PEOPLE = 'pc/pcs/pc-1/members';
const OWN_LIST = 'shopping/group/people?own=true';
const OPEN_LIST = 'shopping/group/people';
const GROUP = 'shopping/group/members';
const INVITES = 'shopping/group/invites';

/** Answers each `METHOD path` from a table and keeps what was asked; a path without an answer is a 404. */
class Server {
  readonly answers = new Map<string, unknown>();
  readonly failures = new Map<string, number>();
  /** Calls whose TV was joined to another one, by the id of the latter. */
  readonly joined = new Map<string, string>();
  readonly requests: { readonly call: string; readonly request: HttpRequest<unknown> }[] = [];

  readonly interceptor: HttpInterceptorFn = (request) => {
    const path = request.urlWithParams.slice(API.length);
    const call = `${request.method} ${path}`;
    this.requests.push({ call, request });
    const tvId = this.joined.get(call);
    if (tvId) {
      const error = { type: 'https://uniover/problems/tv-joined', tvId };
      return throwError(() => new HttpErrorResponse({ status: 404, error }));
    }
    const status = this.failures.get(call) ?? (this.answers.has(call) ? null : 404);
    return status === null
      ? of(new HttpResponse({ status: 200, body: this.answers.get(call) }))
      : throwError(() => new HttpErrorResponse({ status }));
  };

  calls(): string[] {
    return this.requests.map(({ call }) => call);
  }

  writes(): [string, unknown][] {
    return this.requests
      .filter(({ request }) => request.method !== 'GET')
      .map(({ call, request }) => [call, request.body]);
  }
}

const person = (userId: string, name: string, more: object = {}) => ({
  userId,
  name,
  isOwner: false,
  isMember: true,
  ...more,
});
const inGroup = (userId: string, more: object = {}) => ({
  userId,
  isOwner: false,
  deleted: false,
  ...more,
});
const pcPerson = (userId: string, displayName: string, scopes: string[]) => ({
  userId,
  displayName,
  scopes,
});

describe('FamilyBeforeApi', () => {
  let server: Server;
  let api: FamilyBeforeApi;

  beforeEach(() => {
    localStorage.clear();
    server = new Server();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([server.interceptor])),
        { provide: SessionState, useValue: { accountId: signal(ME).asReadonly() } },
      ],
    });
    api = TestBed.inject(FamilyBeforeApi);
  });

  const things = () => {
    server.answers.set('GET tv/tvs?followsJoined=true', {
      items: [
        { id: 'tv-1', name: 'Room TV', isOwner: true },
        { id: 'tv-2', name: 'Visit TV', isOwner: false },
      ],
    });
    server.answers.set('GET pc/status', {
      pcs: [
        { agentId: 'pc-1', name: 'Desk', shared: false },
        { agentId: 'pc-2', name: 'Visit PC', shared: true },
      ],
    });
  };

  it.each(['people', 'links'] as const)(
    'says that this app follows a joined TV when it reads the %s',
    async (read) => {
      await api[read]();
      expect(server.calls()).toContain('GET tv/tvs?followsJoined=true');
      expect(server.calls()).not.toContain('GET tv/tvs');
    },
  );

  describe('a TV joined to another one while the screen was open', () => {
    const INTO_PEOPLE = 'tv/tvs/tv-9/members';
    const joined = (call: string) => server.joined.set(call, 'tv-9');

    it('takes the person out of the TV it became', async () => {
      joined(`GET ${TV_PEOPLE}`);
      server.answers.set(`GET ${INTO_PEOPLE}`, { userIds: [BIA, CAIO], members: [] });
      server.answers.set(`PUT ${INTO_PEOPLE}`, null);
      await api.remove(BIA, { kind: 'tv', id: 'tv-1', name: 'Room TV' });
      expect(server.writes()).toEqual([[`PUT ${INTO_PEOPLE}`, { userIds: [CAIO] }]]);
    });

    it('cancels the link of the TV it became', async () => {
      joined('DELETE tv/tvs/tv-1/share-links/link-1');
      server.answers.set('DELETE tv/tvs/tv-9/share-links/link-1', null);
      const links = `${API}tv/tvs/tv-1/share-links`;
      await api.cancel({ id: 'link-1', links, name: 'Room TV', expiresAt: LATER });
      expect(server.writes().map(([call]) => call)).toEqual([
        'DELETE tv/tvs/tv-1/share-links/link-1',
        'DELETE tv/tvs/tv-9/share-links/link-1',
      ]);
    });
  });

  describe('people', () => {
    const TV_USE = { kind: 'tv', id: 'tv-1', name: 'Room TV' };
    const LIST_USE = { kind: 'list', id: 'list', name: LIST_NAME };
    const pcUse = (options: string[]) => ({ kind: 'pc', id: 'pc-1', name: 'Desk', options });

    const used = () => {
      things();
      server.answers.set(`GET ${TV_PEOPLE}`, {
        userIds: [ME, BIA],
        members: [{ userId: BIA, displayName: 'Bia' }],
      });
      server.answers.set(`GET ${PC_PEOPLE}`, {
        items: [
          pcPerson(BIA, 'Beatriz', ['power', 'control', 'other', 'screen']),
          pcPerson(CAIO, 'Caio', ['control']),
          pcPerson(ME, 'Ana', ['control']),
        ],
      });
      server.answers.set(`GET ${OWN_LIST}`, [
        person(ME, 'Ana', { isOwner: true }),
        person(BIA, 'Bia'),
        person('duda', 'Duda', { isMember: false }),
      ]);
    };

    it('gathers every use of each person, without the account itself', async () => {
      used();
      expect(await api.people()).toEqual([
        { id: BIA, name: 'Bia', uses: [TV_USE, pcUse(['screen', 'power']), LIST_USE] },
        { id: CAIO, name: 'Caio', uses: [pcUse([])] },
      ]);
    });

    it('asks only about the things that the account owns', async () => {
      used();
      await api.people();
      expect(server.calls()).not.toContain('GET tv/tvs/tv-2/members');
      expect(server.calls()).not.toContain('GET pc/pcs/pc-2/members');
    });

    it('takes the name from a later use when the first one has none', async () => {
      used();
      server.answers.set(`GET ${TV_PEOPLE}`, { userIds: [BIA], members: [] });
      const [bia] = await api.people();
      expect(bia.name).toBe('Beatriz');
    });

    it.each([
      ['the TVs', 'GET tv/tvs?followsJoined=true', ['pc', 'list']],
      ['one TV', `GET ${TV_PEOPLE}`, ['pc', 'list']],
      ['the PC status', 'GET pc/status', ['tv', 'list']],
      ['one PC', `GET ${PC_PEOPLE}`, ['tv', 'list']],
      ['the list', `GET ${OWN_LIST}`, ['tv', 'pc']],
    ])('keeps the other kinds when %s cannot be read', async (_what, call, kinds) => {
      used();
      server.failures.set(call, 500);
      const people = await api.people();
      const bia = people.find(({ id }) => id === BIA);
      expect(bia?.uses.map(({ kind }) => kind)).toEqual(kinds);
    });

    it('is empty when nothing answers', async () => {
      expect(await api.people()).toEqual([]);
    });

    it('is empty without things, a PC status or people in the list', async () => {
      server.answers.set('GET tv/tvs?followsJoined=true', { items: [] });
      server.answers.set('GET pc/status', null);
      server.answers.set(`GET ${OWN_LIST}`, []);
      server.answers.set(`GET ${GROUP}`, []);
      expect(await api.people()).toEqual([]);
    });

    it('leaves out the members of a list of somebody else', async () => {
      server.answers.set(`GET ${OWN_LIST}`, [
        person(CAIO, 'Caio', { isOwner: true }),
        person(ME, 'Ana'),
        person(BIA, 'Bia'),
      ]);
      expect(await api.people()).toEqual([]);
    });

    const entered = () => {
      server.answers.set(`GET ${GROUP}`, [inGroup(CAIO, { isOwner: true }), inGroup(ME)]);
      server.answers.set(`GET ${OPEN_LIST}`, [
        person(CAIO, 'Caio', { isOwner: true }),
        person(ME, 'Ana'),
      ]);
    };

    it('puts the list entered by an old link after the people', async () => {
      used();
      entered();
      const people = await api.people();
      expect(people.map(({ id }) => id)).toEqual([BIA, CAIO, JOINED]);
      const joined = people[2];
      expect(joined.name).toBe('Caio');
      expect(joined.uses).toEqual([{ kind: 'joined', id: expect.any(String), name: LIST_NAME }]);
      expect(isUuid(joined.uses[0].id)).toBe(true);
    });

    it.each([
      ['the account is not a member', [inGroup(CAIO, { isOwner: true })]],
      ['the account was taken out', [inGroup(ME, { deleted: true })]],
      ['the list is of the account', [inGroup(ME, { isOwner: true })]],
    ])('has no entered list when %s', async (_why, members) => {
      entered();
      server.answers.set(`GET ${GROUP}`, members);
      expect(await api.people()).toEqual([]);
    });

    it('has no entered list when nobody holds it', async () => {
      entered();
      server.answers.set(`GET ${OPEN_LIST}`, [person(ME, 'Ana')]);
      expect(await api.people()).toEqual([]);
    });
  });

  describe('links', () => {
    const TV_LINKS = 'tv/tvs/tv-1/share-links';
    const PC_LINKS = 'pc/pcs/pc-1/share-links';
    const INVITE = { id: 'invite-1', links: null, name: LIST_NAME, expiresAt: LATER };
    const TV_LINK = {
      id: 'tv-link',
      links: `${API}${TV_LINKS}`,
      name: 'Room TV',
      expiresAt: LATER,
    };
    const PC_LINK = { id: 'pc-link', links: `${API}${PC_LINKS}`, name: 'Desk', expiresAt: LATER };

    const waiting = () => {
      things();
      server.answers.set(`GET ${INVITES}`, [{ id: 'invite-1', expiresAt: LATER }]);
      server.answers.set(`GET ${TV_LINKS}`, { items: [{ id: 'tv-link', expiresAt: LATER }] });
      server.answers.set(`GET ${PC_LINKS}`, { items: [{ id: 'pc-link', expiresAt: LATER }] });
    };

    it('lists the invites and then the links of the own TVs and PCs', async () => {
      waiting();
      expect(await api.links()).toEqual([INVITE, TV_LINK, PC_LINK]);
      expect(server.calls()).not.toContain('GET tv/tvs/tv-2/share-links');
      expect(server.calls()).not.toContain('GET pc/pcs/pc-2/share-links');
    });

    it.each([
      [`GET ${INVITES}`, ['tv-link', 'pc-link']],
      ['GET tv/tvs?followsJoined=true', ['invite-1', 'pc-link']],
      [`GET ${TV_LINKS}`, ['invite-1', 'pc-link']],
      ['GET pc/status', ['invite-1', 'tv-link']],
      [`GET ${PC_LINKS}`, ['invite-1', 'tv-link']],
    ])('leaves out only what cannot be read: %s', async (call, ids) => {
      waiting();
      server.failures.set(call, 500);
      expect((await api.links()).map(({ id }) => id)).toEqual(ids);
    });

    it('is empty when nothing waits', async () => {
      server.answers.set(`GET ${INVITES}`, []);
      server.answers.set('GET tv/tvs?followsJoined=true', { items: [] });
      server.answers.set('GET pc/status', { pcs: [] });
      expect(await api.links()).toEqual([]);
    });
  });

  describe('cancel', () => {
    const link = (links: string | null) => ({ id: 'a/b', links, name: 'x', expiresAt: LATER });

    it.each([
      ['an invite of the list', null, `POST ${INVITES}/a%2Fb/revoke`, {}],
      ['a TV link', `${API}tv/tvs/tv-1/share-links`, 'DELETE tv/tvs/tv-1/share-links/a%2Fb', null],
      ['a PC link', `${API}pc/pcs/pc-1/share-links`, 'DELETE pc/pcs/pc-1/share-links/a%2Fb', null],
    ])('revokes %s', async (_what, links, call, body) => {
      server.answers.set(call, null);
      await api.cancel(link(links));
      expect(server.writes()).toEqual([[call, body]]);
    });

    it('takes a link that is already gone as cancelled', async () => {
      await expect(api.cancel(link(null))).resolves.toBeUndefined();
    });

    it.each([0, 403, 500])('fails when the answer is %i', async (status) => {
      server.failures.set(`POST ${INVITES}/a%2Fb/revoke`, status);
      await expect(api.cancel(link(null))).rejects.toMatchObject({ status });
    });
  });

  describe('withdraw', () => {
    const PUT = `PUT ${PC_PEOPLE}/bia`;
    const allows = (...scopes: string[]) =>
      server.answers.set(`GET ${PC_PEOPLE}`, { items: [pcPerson(BIA, 'Bia', scopes)] });

    it.each([
      ['screen', ['control', 'power']],
      ['power', ['control', 'screen']],
    ] as const)('takes %s away and keeps the rest', async (option, scopes) => {
      allows('control', 'screen', 'power');
      server.answers.set(PUT, null);
      await api.withdraw(BIA, 'pc-1', option);
      expect(server.writes()).toEqual([[PUT, { scopes }]]);
    });

    it('writes nothing when the option is not allowed any more', async () => {
      allows('control', 'power');
      await api.withdraw(BIA, 'pc-1', 'screen');
      expect(server.writes()).toEqual([]);
    });

    it('writes nothing when the person left the PC', async () => {
      allows('control', 'screen');
      await api.withdraw(CAIO, 'pc-1', 'screen');
      expect(server.writes()).toEqual([]);
    });

    it('takes a PC or a share that is gone as done', async () => {
      await expect(api.withdraw(BIA, 'pc-1', 'screen')).resolves.toBeUndefined();
      allows('control', 'screen');
      await expect(api.withdraw(BIA, 'pc-1', 'screen')).resolves.toBeUndefined();
      expect(server.calls()).toContain(PUT);
    });

    it.each([`GET ${PC_PEOPLE}`, PUT])('fails when %s is refused', async (call) => {
      allows('control', 'screen');
      server.answers.set(PUT, null);
      server.failures.set(call, 403);
      await expect(api.withdraw(BIA, 'pc-1', 'screen')).rejects.toMatchObject({ status: 403 });
    });
  });

  describe('remove', () => {
    const use = (kind: OldUse['kind'], id: string): OldUse => ({ kind, id, name: 'x' });
    const TV = use('tv', 'tv-1');
    const PC = use('pc', 'pc-1');
    const LIST = use('list', 'list');
    const ENTERED = use('joined', 'operation-1');

    it('deletes the share of a PC', async () => {
      const call = `DELETE ${PC_PEOPLE}/a%2Fb`;
      server.answers.set(call, null);
      await api.remove('a/b', PC);
      expect(server.writes()).toEqual([[call, null]]);
    });

    it('marks the member of the list as deleted, with a new operation', async () => {
      const call = `PUT ${GROUP}/bia`;
      server.answers.set(call, null);
      await api.remove(BIA, LIST);
      const [[sent, body]] = server.writes();
      expect(sent).toBe(call);
      expect(body).toEqual({ operationId: expect.any(String), deleted: true });
      expect(isUuid((body as { operationId: string }).operationId)).toBe(true);
    });

    it('leaves the entered list with the same operation in every attempt', async () => {
      const call = 'POST shopping/group/leave';
      server.failures.set(call, 500);
      await expect(api.remove(JOINED, ENTERED)).rejects.toMatchObject({ status: 500 });
      server.failures.clear();
      server.answers.set(call, null);
      await api.remove(JOINED, ENTERED);
      const attempt = [call, { operationId: 'operation-1', deleted: false }];
      expect(server.writes()).toEqual([attempt, attempt]);
    });

    it('sends the TV the people of now, without the one removed', async () => {
      server.answers.set(`GET ${TV_PEOPLE}`, { userIds: [BIA, CAIO], members: [] });
      server.answers.set(`PUT ${TV_PEOPLE}`, null);
      await api.remove(BIA, TV);
      expect(server.writes()).toEqual([[`PUT ${TV_PEOPLE}`, { userIds: [CAIO] }]]);
    });

    it('writes nothing to a TV that the person does not use any more', async () => {
      server.answers.set(`GET ${TV_PEOPLE}`, { userIds: [CAIO], members: [] });
      await api.remove(BIA, TV);
      expect(server.writes()).toEqual([]);
    });

    it.each([TV, PC, LIST, ENTERED])('takes a $kind that is gone as removed', async (gone) => {
      await expect(api.remove(BIA, gone)).resolves.toBeUndefined();
      expect(server.requests).toHaveLength(1);
    });

    it.each([
      [TV, `GET ${TV_PEOPLE}`],
      [TV, `PUT ${TV_PEOPLE}`],
      [PC, `DELETE ${PC_PEOPLE}/bia`],
      [LIST, `PUT ${GROUP}/bia`],
      [ENTERED, 'POST shopping/group/leave'],
    ])('propagates a refusal of a $kind: %#', async (refused, call) => {
      server.answers.set(`GET ${TV_PEOPLE}`, { userIds: [BIA], members: [] });
      server.failures.set(call, 403);
      await expect(api.remove(BIA, refused)).rejects.toMatchObject({ status: 403 });
    });
  });
});
