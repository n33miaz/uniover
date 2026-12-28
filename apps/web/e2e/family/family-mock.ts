import type { BrowserContext } from '@playwright/test';
import { GUEST, type IdentityMock, OWNER_ID } from '../auth/identity-mock';
import { json, problem } from '../auth/identity-replies';

const ID = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
export const DAUGHTER = ID(1);
export const VISIT = ID(2);
export const HOLDER = ID(3);
export const LINK = ID(81);
export const ROOM_TV = ID(11);
export const DESK_PC = ID(21);
const TV_SCOPES = ['control', 'power', 'launch'];

interface Share {
  module: string;
  itemId: string | null;
  scopes: string[];
}

const THINGS = [
  {
    module: 'module:tv',
    scopes: TV_SCOPES,
    things: [
      { id: ROOM_TV, name: 'TV da Sala' },
      { id: ID(12), name: 'TV do Quarto' },
    ],
  },
  {
    module: 'module:pc',
    scopes: ['control', 'screen', 'power'],
    things: [
      { id: DESK_PC, name: 'Mesa' },
      { id: ID(22), name: 'Notebook' },
    ],
  },
  { module: 'module:climate', scopes: ['use'], things: [{ id: ID(31), name: 'Ar da Sala' }] },
  {
    module: 'module:shopping',
    scopes: ['use'],
    things: [{ id: ID(41), name: 'Lista de Compras' }],
  },
];

export interface FamilyMock {
  /** The family of the account; `null` while there is none. */
  own: { name: string; shares: Share[]; members: Record<string, unknown>[] } | null;
  others: Record<string, unknown>[];
  /** The links that nobody used yet. */
  links: Record<string, unknown>[];
  /** Who uses the TV, the PC and the list by the old routes: the name of each id. */
  readonly before: {
    tv: Record<string, string>;
    pc: Record<string, string>;
    list: Record<string, string>;
  };
  /** The writes that arrived, in order. */
  readonly writes: { route: string; body: unknown }[];
  /** The links created: the secret of each one. */
  readonly secrets: string[];
  readonly passwords: { action: string; password: string }[];
}

export function person(userId: string, displayName: string, more: object = {}) {
  return {
    userId,
    displayName,
    isOwner: false,
    joinedAt: '2026-12-20T12:00:00Z',
    kind: 'family',
    until: null,
    length: null,
    paused: false,
    shares: [],
    ...more,
  };
}

/** What a guest of the tests has: one TV. */
export const oneTv: Share = { module: 'module:tv', itemId: ROOM_TV, scopes: TV_SCOPES };
export const everyTv: Share = { ...oneTv, itemId: null };
export const theAir: Share = { module: 'module:climate', itemId: null, scopes: ['use'] };
export const theList: Share = { module: 'module:shopping', itemId: null, scopes: ['use'] };

/**
 * The family as in the contract, on top of the identity of the test. Giving more asks for the confirmation, one for each
 * action. Call it after `mockIdentityApi`.
 */
export async function mockFamilyApi(
  context: BrowserContext,
  identity: IdentityMock,
): Promise<FamilyMock> {
  const mock: FamilyMock = {
    own: null,
    others: [],
    links: [],
    before: { tv: {}, pc: {}, list: {} },
    writes: [],
    secrets: [],
    passwords: [],
  };
  const confirmed = new Set<string>();
  const me = () => (identity.role === 'guest' ? identity.guests.at(-1)?.id : null) ?? OWNER_ID;
  const own = () =>
    mock.own && {
      id: ID(90),
      name: mock.own.name,
      role: 'owner',
      shares: mock.own.shares,
      members: [person(me(), GUEST.displayName, { isOwner: true }), ...mock.own.members],
    };

  await context.route('**/api/v1/identity/step-up/password', (route) => {
    const body = route.request().postDataJSON() as { action: string; password: string };
    mock.passwords.push(body);
    if (body.password !== GUEST.password) {
      return problem(route, 403, 'invalid-password', 'Senha incorreta.');
    }
    confirmed.add(body.action);
    return json(route, 200, { action: body.action, expiresAt: '2030-01-01T00:00:00Z' });
  });

  await context.route('**/api/v1/identity/household**', (route) => {
    const request = route.request();
    const token = request.headers()['authorization']?.replace('Bearer ', '');
    if (!token || !identity.issuedTokens.includes(token)) {
      return problem(route, 401, 'unauthenticated', 'Sessão inválida.');
    }
    const path = new URL(request.url()).pathname.replace('/api/v1/identity/household', '');
    const [method, body] = [request.method(), request.postDataJSON() as Record<string, unknown>];
    if (method === 'GET') {
      if (path === '/invites') return json(route, 200, mock.links);
      return path === '/things'
        ? json(route, 200, THINGS)
        : json(route, 200, { own: own(), others: mock.others });
    }
    const action = `identity.household-${path === '/invites' ? 'invite' : 'manage'}`;
    if (['/shares', '/invites'].includes(path) && !confirmed.has(action)) {
      return problem(route, 403, 'step-up-required', 'Confirme.', {
        code: 'step_up_required',
        action,
      });
    }
    mock.writes.push({ route: `${method} ${path}`, body });
    if (method === 'POST' && path === '') {
      mock.own = { name: String(body['name']), shares: [], members: [] };
    }
    if (path.endsWith('/revoke')) {
      mock.links = mock.links.filter(({ id }) => path !== `/invites/${String(id)}/revoke`);
      return route.fulfill({ status: 204 });
    }
    if (path === '/shares') mock.own!.shares = body['shares'] as Share[];
    if (path === '/invites') {
      const secret = `segredo-de-teste-${mock.secrets.length}`.padEnd(43, '0');
      mock.secrets.push(secret);
      return json(route, 200, { id: ID(80), token: secret, expiresAt: '2030-01-01T00:00:00Z' });
    }
    return json(route, 200, own());
  });
  await mockOldRoutes(context, mock, me);
  return mock;
}

/** The routes from before the family: one TV, one PC and the list of the account, and who uses each one. */
async function mockOldRoutes(context: BrowserContext, mock: FamilyMock, me: () => string) {
  const named = (people: Record<string, string>) =>
    Object.entries(people).map(([userId, displayName]) => ({ userId, displayName }));
  const members = `**/api/v1/tv/tvs/${ROOM_TV}/members`;

  await context.route('**/api/v1/tv/tvs', (route) =>
    json(route, 200, { items: [{ id: ROOM_TV, name: 'TV da Sala', isOwner: true }] }),
  );
  await context.route(members, (route) => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as { userIds: string[] };
      mock.writes.push({ route: 'PUT tv', body });
      mock.before.tv = Object.fromEntries(
        Object.entries(mock.before.tv).filter(([id]) => body.userIds.includes(id)),
      );
    }
    const people = named(mock.before.tv);
    return json(route, 200, { userIds: people.map(({ userId }) => userId), members: people });
  });
  await context.route('**/api/v1/pc/status', (route) =>
    json(route, 200, { pcs: [{ agentId: DESK_PC, name: 'Mesa', shared: false }] }),
  );
  await context.route(`**/api/v1/pc/pcs/${DESK_PC}/members**`, (route) => {
    if (route.request().method() === 'GET') {
      return json(route, 200, { items: named(mock.before.pc) });
    }
    const id = new URL(route.request().url()).pathname.split('/').at(-1)!;
    mock.writes.push({ route: `DELETE pc ${id}`, body: null });
    delete mock.before.pc[id];
    return route.fulfill({ status: 204 });
  });
  await context.route('**/api/v1/shopping/group/people', (route) =>
    json(route, 200, [
      { userId: me(), name: GUEST.displayName, isOwner: true, isMember: true },
      ...named(mock.before.list).map(({ userId, displayName: name }) => ({
        userId,
        name,
        isOwner: false,
        isMember: true,
      })),
    ]),
  );
  await context.route('**/api/v1/shopping/group/members/*', (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1)!;
    const body = route.request().postDataJSON() as { deleted: boolean };
    mock.writes.push({ route: `PUT list ${id}`, body: { deleted: body.deleted } });
    delete mock.before.list[id];
    return json(route, 200, {});
  });
}
