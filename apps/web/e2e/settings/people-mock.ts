import { BrowserContext, Route } from '@playwright/test';
import { IdentityMock, OWNER_ID } from '../auth/identity-mock';

const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

interface MockLimit {
  day: string;
  minutes: number | null;
  hours: { from: string; to: string }[];
}

export interface PeopleMock {
  /** Os limites em vigor, por módulo. */
  limits: Record<string, MockLimit[]>;
  extra: number;
  readonly managers: Set<string>;
  /** O que cada escrita levou, na ordem. */
  readonly writes: { path: string; method: string; body: unknown }[];
  /** A pessoa da sessão tem `people` em `manages`. */
  manages: boolean;
  /** Falha as leituras do tempo com este código; 0 derruba a conexão. */
  failTime: number | null;
  /** O tempo da TV acabou: `/me/usage` e todo pedido do módulo dizem isso. */
  tvClosed: { reason: 'minutes' | 'hours'; opensAt: string } | null;
  /** A TV fecha neste instante, dentro do tempo de avisar. */
  tvClosesAt: string | null;
}

/** Dias seguidos com o mesmo limite, para semear um teste. */
export const everyDay = (minutes: number | null, hours: MockLimit['hours'] = []): MockLimit[] =>
  DAYS.map((day) => ({ day, minutes, hours }));

function problem(route: Route, status: number, kind: string, extra: object = {}) {
  return route.fulfill({
    status,
    headers: { 'content-type': 'application/problem+json' },
    body: JSON.stringify({ type: `https://uniover.app/problems/${kind}`, status, ...extra }),
  });
}

const dayAgo = (days: number) => {
  const date = new Date(Date.now() - days * 86_400_000);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
};

/** As rotas de pessoas do ADR 0051, por cima do `mockIdentityApi` (registre depois dele). */
export async function mockPeopleApi(
  context: BrowserContext,
  identity: IdentityMock,
): Promise<PeopleMock> {
  const mock: PeopleMock = {
    limits: {},
    extra: 0,
    managers: new Set(),
    writes: [],
    manages: false,
    failTime: null,
    tvClosed: null,
    tvClosesAt: null,
  };

  const moduleUsage = (module: string) => {
    const tv = module === 'module:tv';
    const limits = mock.limits[module] ?? [];
    const minutes = limits[0]?.minutes ?? null;
    const closed = tv ? mock.tvClosed : null;
    return {
      module,
      measured: tv,
      open: !closed,
      reason: closed?.reason ?? null,
      opensAt: closed?.opensAt ?? null,
      closesAt: tv ? mock.tvClosesAt : null,
      warning: tv && mock.tvClosesAt !== null,
      minutesUsedToday: tv ? 45 : 0,
      minutesLeftToday: minutes === null ? null : Math.max(0, minutes + mock.extra - 45),
      extraMinutesToday: tv ? mock.extra : 0,
      minutesLast7Days: tv ? 340 : 0,
      minutesLast30Days: tv ? 1210 : 0,
      days: tv
        ? [45, 80, 0, 120, 95].map((used, ago) => ({ day: dayAgo(ago), minutes: used }))
        : [],
      limits,
      timesClosed: { last7Days: 1, last30Days: 3 },
      extraMinutes: { last7Days: 30, last30Days: 60 },
    };
  };
  const time = () => ({
    timeZone: 'America/Sao_Paulo',
    lastActivityAt: '2026-12-07T21:10:00Z',
    modules: ['module:tv', 'module:pc'].map(moduleUsage),
    devices: [
      { module: 'module:tv', name: 'Sala', lastUsedAt: '2026-12-07T21:10:00Z' },
      { module: 'module:tv', name: 'Quarto', lastUsedAt: '2026-12-05T18:00:00Z' },
    ],
  });
  const readTime = (route: Route, body: object) => {
    if (mock.failTime === 0) return route.abort('internetdisconnected');
    if (mock.failTime) return problem(route, mock.failTime, 'x');
    return route.fulfill({ json: body });
  };

  await context.route('**/api/v1/identity/me', async (route) => {
    if (route.request().method() !== 'GET' || !identity.loggedIn || identity.role !== 'guest') {
      return route.fallback();
    }
    const guest = identity.guests.at(-1)!;
    return route.fulfill({
      json: {
        id: guest.id,
        email: guest.email,
        displayName: guest.displayName,
        role: 'guest',
        displayNameConfirmed: true,
        permissions: guest.permissions ?? identity.guestPermissions,
        manages: mock.manages ? ['people'] : [],
      },
    });
  });

  await context.route('**/api/v1/identity/me/usage', (route) =>
    readTime(route, {
      ...time(),
      measured: ['last-access', 'tv.commands', 'time.module:tv', 'last-activity', 'devices'],
      managedBy: [{ id: OWNER_ID, displayName: identity.owner.displayName, role: 'owner' }],
    }),
  );

  await context.route('**/api/v1/identity/guests', (route) => {
    // Quem administra pessoas recebe só quem administra: nem outro administrador, nem a própria conta.
    const self = identity.role === 'guest' ? identity.guests.at(-1)?.id : undefined;
    return route.fulfill({
      json: identity.guests
        .filter(({ id }) => !self || (id !== self && !mock.managers.has(id)))
        .map(({ id, displayName, email, createdAt, disabledAt, pausedAt, permissions }) => ({
          id,
          displayName,
          email,
          createdAt,
          disabledAt,
          pausedAt: pausedAt ?? null,
          permissions: permissions ?? identity.guestPermissions,
          managesPeople: mock.managers.has(id),
        })),
    });
  });

  // O `mockIdentityApi` recusa aos convidados estas leituras, que a API abre a quem administra pessoas.
  await context.route(/\/api\/v1\/identity\/(guest-invites|people-usage)$/, (route) =>
    identity.role === 'guest' && mock.manages && route.request().method() === 'GET'
      ? route.fulfill({ json: [] })
      : route.fallback(),
  );

  await context.route('**/api/v1/identity/audit?*', (route) =>
    route.fulfill({
      json: {
        items: ['tv.key', 'login_succeeded', 'usage_limits_changed'].map((action, index) => ({
          id: `00000000-0000-4000-8000-00000000010${index}`,
          module: action === 'tv.key' ? 'tv' : 'identity',
          action,
          outcome: 'success',
          occurredAt: '2026-12-07T21:10:00Z',
          actor: { id: OWNER_ID, displayName: identity.owner.displayName },
          target: action === 'tv.key' ? 'VOLUME_UP/short' : null,
          targetAccount: null,
          detail: null,
          ip: null,
          userAgent: null,
        })),
        nextCursor: null,
      },
    }),
  );

  await context.route(
    /\/api\/v1\/identity\/guests\/[^/]+\/(usage|limits|extra-minutes|people-manager)$/,
    (route) => {
      const request = route.request();
      const [, id, action] = /guests\/([^/]+)\/([a-z-]+)$/.exec(new URL(request.url()).pathname)!;
      const method = request.method();
      if (action === 'usage') return readTime(route, time());
      if (action === 'people-manager' && !identity.stepUpValid) {
        return problem(route, 403, 'step-up-required', {
          code: 'step_up_required',
          action: 'identity.people-manager-change',
        });
      }
      const body: unknown = request.postDataJSON();
      mock.writes.push({ path: action, method, body });
      if (action === 'people-manager') {
        if (method === 'POST') mock.managers.add(id);
        else mock.managers.delete(id);
        return route.fulfill({ status: 204 });
      }
      if (action === 'limits') {
        const { modules } = body as { modules: { module: string; days: MockLimit[] }[] };
        mock.limits = Object.fromEntries(modules.map(({ module, days }) => [module, days]));
      } else {
        mock.extra += (body as { minutes: number }).minutes;
      }
      return route.fulfill({ json: time() });
    },
  );

  // Com o tempo no fim, a API recusa todo pedido do módulo, inclusive os que as telas da TV já faziam.
  await context.route('**/api/v1/tv/**', (route) =>
    mock.tvClosed && identity.role === 'guest'
      ? problem(route, 403, 'usage-time', {
          code: mock.tvClosed.reason === 'hours' ? 'usage_outside_hours' : 'usage_minutes_ended',
          module: 'module:tv',
          opensAt: mock.tvClosed.opensAt,
        })
      : route.fallback(),
  );
  return mock;
}
