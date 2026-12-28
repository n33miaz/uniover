import type { BrowserContext } from '@playwright/test';
import { GUEST, type IdentityMock, OWNER_ID } from '../auth/identity-mock';
import { json, problem } from '../auth/identity-replies';

const ID = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
export const DAUGHTER = ID(1);
export const VISIT = ID(2);
export const HOLDER = ID(3);
const ROOM_TV = ID(11);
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
      { id: ID(21), name: 'Mesa' },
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
  const mock: FamilyMock = { own: null, others: [], writes: [], secrets: [], passwords: [] };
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
    if (path === '/shares') mock.own!.shares = body['shares'] as Share[];
    if (path === '/invites') {
      const secret = `segredo-de-teste-${mock.secrets.length}`.padEnd(43, '0');
      mock.secrets.push(secret);
      return json(route, 200, { id: ID(80), token: secret, expiresAt: '2030-01-01T00:00:00Z' });
    }
    return json(route, 200, own());
  });
  return mock;
}
