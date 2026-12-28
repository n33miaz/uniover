import type { BrowserContext } from '@playwright/test';
import type { IdentityMock } from '../auth/identity-mock';
import { json, problem } from '../auth/identity-replies';

export const FAMILY_SECRET = 'segredo-de-teste-'.padEnd(43, '0');
export const FAMILY_LINK = `/convite?m=familia#${FAMILY_SECRET}`;

export interface EnterMock {
  name: string;
  modules: string[];
  until: string | null;
  used: boolean;
  /** What accepting answers instead: the kind of a 409. */
  refusal: string | null;
  readonly calls: { path: string; body: unknown }[];
}

/** The link of a family as in the contract, on top of the identity of the test. Call it after `mockIdentityApi`. */
export async function mockFamilyInvite(
  context: BrowserContext,
  identity: IdentityMock,
): Promise<EnterMock> {
  const mock: EnterMock = {
    name: 'Família da Avó',
    modules: ['module:tv', 'module:climate', 'module:shopping'],
    until: null,
    used: false,
    refusal: null,
    calls: [],
  };
  await context.route('**/api/v1/identity/household/invites/*', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.split('/').at(-1)!;
    const body = request.postDataJSON() as Record<string, string>;
    const headers = request.headers();
    mock.calls.push({ path, body });
    const token = headers['authorization']?.replace('Bearer ', '');
    if (path !== 'accept-new' && !(token && identity.issuedTokens.includes(token))) {
      return problem(route, 401, 'unauthenticated', 'Sessão inválida.');
    }
    if (path === 'accept-new' && headers['x-uniover-client'] !== 'web') {
      return problem(route, 400, 'validation-failed', 'Cabeçalho ausente.');
    }
    if (mock.used || body['token'] !== FAMILY_SECRET) {
      return problem(route, 410, 'household-invite-invalid', 'Este convite não vale mais.');
    }
    if (path === 'preview') {
      const { name, modules, until } = mock;
      return json(route, 200, {
        name,
        modules,
        until,
        kind: 'family',
        expiresAt: '2030-01-01T00:00:00Z',
      });
    }
    if (mock.refusal) return problem(route, 409, mock.refusal, 'Recusado.');
    mock.used = true;
    if (path === 'accept') {
      identity.guests.at(-1)!.permissions = [...mock.modules];
      return json(route, 200, null);
    }
    identity.guests.push({
      id: '00000000-0000-4000-8000-000000000082',
      displayName: body['name'],
      email: body['email'],
      password: body['password'],
      createdAt: '2026-12-28T12:00:00Z',
      disabledAt: null,
      nameConfirmed: true,
      permissions: [...mock.modules],
    });
    identity.role = 'guest';
    identity.loggedIn = true;
    const accessToken = `eyJ.nova-conta.${identity.issuedTokens.length}`;
    identity.issuedTokens.push(accessToken);
    return json(route, 200, { accessToken, expiresIn: 600 });
  });
  return mock;
}
