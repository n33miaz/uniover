import { BrowserContext, expect, Page, Route } from '@playwright/test';
import { ALL_PERMISSIONS, IdentityMock } from '../auth/identity-mock';
import {
  FOCUS_DEFAULTS,
  HOT_STATE,
  MockFailure,
  MockTv,
  SHORTCUTS,
  TvMock,
  TvRequest,
} from './tv-mock-data';

export * from './tv-mock-data';

const PROBLEM_BASE = 'https://uniover.app/problems/';

/**
 * A permissão que cada rota da API exige (a política por rota): ver a TV, controlar, desligar, abrir apps, editar os
 * atalhos e ler o histórico. `null` é uma rota que o mock não conhece (cai no 404 de sempre).
 */
function requiredPermission(method: string, path: string): string | null {
  if (
    method === 'GET' &&
    (path === '/state' ||
      path === '/shortcuts' ||
      path === '/tvs' ||
      path === '/layout' ||
      path === '/config/agent')
  ) {
    return 'module:tv';
  }
  if (method === 'GET' && path === '/permission') return 'module:tv';
  if (method === 'POST' && path === '/share-links/accept') return 'module:tv';
  if (method === 'POST' && path === '/permission/request') return 'tv:control';
  if (method === 'POST' && path === '/permission/lease') return 'tv:control';
  if (method === 'GET' && path === '/cleanup/latest') return 'tv:control';
  if (
    method === 'POST' &&
    ['/wake', '/power/on', '/presence', '/keys', '/text', '/cleanup', '/settings/open'].includes(
      path,
    )
  )
    return 'tv:control';
  if (method === 'POST' && path === '/power/off') return 'tv:power';
  if (path === '/power/schedule' && ['GET', 'PUT', 'DELETE'].includes(method)) return 'tv:power';
  if (
    method === 'POST' &&
    (path === '/shortcuts/refresh' || /^\/shortcuts\/[^/]+\/launch$/.test(path))
  ) {
    return 'tv:launch';
  }
  if (method === 'PATCH' && /^\/shortcuts\/[^/]+$/.test(path)) return 'tv:edit-shortcuts';
  if (method === 'PUT' && path === '/shortcuts/order') return 'tv:edit-shortcuts';
  return null;
}

/**
 * O que a conta da sessão aberta pode fazer, pela mesma regra de `GET /me` no mock de identidade (os dois não podem
 * divergir): o dono tudo; a convidada a lista dela, ou `guestPermissions`; sem linha de convidada, tudo.
 */
function permissionsOf(identity: IdentityMock): readonly string[] {
  const guest = identity.role === 'guest' ? identity.guests.at(-1) : undefined;
  return guest ? (guest.permissions ?? identity.guestPermissions) : ALL_PERMISSIONS;
}

/** O id da conta da sessão aberta no simulador de identidade. */
function accountOf(identity: IdentityMock): string | null {
  return (identity.role === 'guest' ? identity.guests.at(-1)?.id : undefined) ?? null;
}

/**
 * As TVs que a conta vê (a regra da API): o administrador, todas; as demais, as de que são membros; quem não é membro de
 * nenhuma continua vendo a padrão. A lista sai com a padrão na frente e depois por nome, como a API a ordena.
 */
function visibleTvs(mock: TvMock, identity: IdentityMock): MockTv[] {
  if (!mock.tvs) return [];
  const all = [...mock.tvs].sort(
    (a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name),
  );
  if (identity.role === 'owner') return all;
  const me = accountOf(identity);
  const own = all.filter((tv) => me !== null && (mock.members[tv.id] ?? []).includes(me));
  return own.length > 0 ? own : all.filter((tv) => tv.isDefault);
}

function problem(route: Route, failure: MockFailure) {
  return route.fulfill({
    status: failure.status,
    headers: { 'content-type': 'application/problem+json', ...failure.headers },
    body: JSON.stringify({
      type: PROBLEM_BASE + failure.kind,
      title: failure.kind,
      status: failure.status,
      ...failure.extra,
    }),
  });
}

function json(route: Route, status: number, body: unknown) {
  return route.fulfill({
    status,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/**
 * Simula a API da TV no formato da real: login obrigatório, `POWER` recusado em `/keys` (400), todo POST com corpo
 * precisa de `Content-Type: application/json` (senão a API real responde 415) e desligar não pede passkey. Cada rota
 * confere a permissão da conta da sessão aberta, como a política por rota da API: o dono pode tudo, a convidada o que a
 * lista dela traz (e toda ação da TV exige ver a TV); o que falta é recusado com 403 e registrado em `denied`.
 */
export async function mockTvApi(context: BrowserContext, identity: IdentityMock): Promise<TvMock> {
  const mock: TvMock = {
    requests: [],
    denied: [],
    state: { ...HOT_STATE },
    shortcuts: SHORTCUTS.map((s) => ({ ...s })),
    tvs: null,
    members: {},
    names: {},
    shareLinks: [],
    layouts: {},
    powerSchedule: { active: null, last: null },
    shortcutsGate: null,
    commandFailure: null,
    wakeFailure: null,
    orderFailure: null,
    orderGate: null,
    stateGate: null,
    cleanupResult: {
      ok: true,
      latencyMs: 9000,
      closedApps: 6,
      freedMb: 383,
      memoryBeforeMb: 214,
      memoryAfterMb: 597,
      failedSteps: [],
    },
    cleanupGate: null,
    powerOffOutcome: 'off',
    powerOnOutcome: 'on',
    powerOnGate: null,
    powerOffGate: null,
    ownPcs: [],
    nearby: {},
    nearbyGate: null,
    permissionAnswer: 'asked',
    grantOnAsk: true,
    pairAnswer: 'ok',
    settingsAnswer: 'ok',
    settingsScreens: () =>
      mock.requests
        .filter((r) => r.method === 'POST' && r.path === '/settings/open')
        .map((r) => String(r.body?.['screen'])),
    pairBodies: () =>
      mock.requests
        .filter((r) => r.method === 'POST' && r.path === '/pair')
        .map((r) => r.body ?? {}),
    powerOffModes: () =>
      mock.requests
        .filter((r) => r.method === 'POST' && r.path === '/power/off')
        .map((r) => (typeof r.body?.['mode'] === 'string' ? r.body['mode'] : null)),
    count: (path) => mock.requests.filter((r) => r.method === 'POST' && r.path === path).length,
    keysSent: () =>
      mock.requests.filter((r) => r.path === '/keys').map((r) => String(r.body?.['key'])),
  };

  await context.route('**/api/v1/tv/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace('/api/v1/tv', '');
    const tvId = url.searchParams.get('tvId');
    const method = request.method();
    const headers = request.headers();
    const isJson = (headers['content-type'] ?? '').startsWith('application/json');
    const body = isJson ? (request.postDataJSON() as Record<string, unknown> | null) : null;
    mock.requests.push({ method, path, body, tvId });

    if (identity.offline) return route.abort('internetdisconnected');
    if (request.postData() && !isJson) {
      return problem(route, { status: 415, kind: 'unsupported-media-type' });
    }

    const bearer = headers['authorization']?.replace(/^Bearer /, '');
    if (!bearer || !identity.issuedTokens.includes(bearer)) {
      return problem(route, { status: 401, kind: 'unauthenticated' });
    }

    // A política de cada rota: a permissão da rota, e toda ação da TV exige também ver a TV (como na API).
    const needed = requiredPermission(method, path);
    if (needed) {
      const granted = permissionsOf(identity);
      if (!granted.includes(needed) || (needed !== 'module:tv' && !granted.includes('module:tv'))) {
        mock.denied.push({ method, path, body, tvId });
        return problem(route, { status: 403, kind: 'forbidden' });
      }
    }

    // O histórico é só do administrador: as demais contas recebem 403 e a recusa fica registrada.
    if (method === 'GET' && path === '/commands/recent') {
      if (identity.role !== 'owner') {
        mock.denied.push({ method, path, body, tvId });
        return problem(route, { status: 403, kind: 'forbidden' });
      }
      const found = mock.tvs?.find((tv) => tv.id === tvId);
      if (mock.tvs && !found) return problem(route, { status: 404, kind: 'not-found' });
      return json(
        route,
        200,
        (found?.history ?? []).map((row) => ({ ...row, byMe: false })),
      );
    }

    // Várias TVs: a lista, a administração (só do dono, com a passkey) e a escolha de qual TV responde cada pedido.
    if (mock.tvs) {
      const handled = await handleTvs(route, mock, identity, { method, path, body, tvId });
      if (handled) return;
    }
    // Sem `tvId` a API usa a única visível (ou a padrão, ou a primeira por nome); com ele, a pedida.
    const chosen = !mock.tvs
      ? null
      : tvId
        ? (mock.tvs.find((tv) => tv.id === tvId) ?? null)
        : (visibleTvs(mock, identity)[0] ?? null);
    if (mock.tvs && tvId && !visibleTvs(mock, identity).some((tv) => tv.id === tvId)) {
      return problem(route, { status: 404, kind: 'not-found' });
    }

    if (path === '/layout' && chosen) {
      if (method === 'GET') {
        const layout = mock.layouts[chosen.id];
        return layout ? json(route, 200, layout) : route.fulfill({ status: 204 });
      }
      if (identity.role !== 'owner') return problem(route, { status: 403, kind: 'forbidden' });
      if (method === 'POST' && mock.layouts[chosen.id])
        return problem(route, { status: 409, kind: 'conflict' });
      if (method === 'POST' || method === 'PUT') {
        mock.layouts[chosen.id] = body ?? {};
        return json(route, 200, body);
      }
    }

    // As TVs da conta que esperam o aceite: o administrador só as que usa (a padrão); as demais, as de que são membros.
    if (method === 'GET' && path === '/permission' && mock.tvs) {
      const me = accountOf(identity);
      const items = visibleTvs(mock, identity)
        .filter(
          (tv) =>
            tv.permissionNeeded === true &&
            (identity.role === 'owner'
              ? tv.isDefault
              : (mock.members[tv.id] ?? []).includes(me ?? '')),
        )
        .map((tv) => ({ tvId: tv.id, name: tv.name }));
      return json(route, 200, { items });
    }
    // O aval do celular enquanto a tela que avisa do pedido está à vista (`active: false` o encerra).
    if (method === 'POST' && path === '/permission/lease') {
      return json(route, 200, { supported: true, seconds: 15 });
    }
    if (method === 'POST' && path === '/permission/request' && chosen) {
      if (mock.permissionAnswer === 'unsupported') {
        return problem(route, { status: 409, kind: 'permission-unsupported' });
      }
      if (mock.permissionAnswer === 'unreachable') {
        return problem(route, {
          status: 502,
          kind: 'command-failed',
          extra: { agentError: 'tv_unreachable' },
        });
      }
      if (mock.permissionAnswer === 'standby') {
        return problem(route, {
          status: 502,
          kind: 'command-failed',
          extra: { agentError: 'tv_standby' },
        });
      }
      if (mock.permissionAnswer === 'busy') {
        return problem(route, {
          status: 502,
          kind: 'command-failed',
          extra: { agentError: 'permission_in_progress' },
        });
      }
      if (mock.grantOnAsk) chosen.permissionNeeded = false;
      return json(route, 200, { ok: true, latencyMs: 40 });
    }

    // Parear a Android TV: o dono, ou quem pareou o PC desta TV, e só em dois passos que a pessoa mesma pede.
    if (method === 'POST' && path === '/pair') {
      if (identity.role !== 'owner' && !mock.ownPcs.some((pc) => pc.slug === chosen?.agentSlug)) {
        mock.denied.push({ method, path, body, tvId });
        return problem(route, { status: 403, kind: 'forbidden' });
      }
      if (mock.pairAnswer === 'unsupported') {
        return problem(route, { status: 409, kind: 'pair-unsupported' });
      }
      if (mock.pairAnswer === 'unreachable') {
        return problem(route, {
          status: 502,
          kind: 'command-failed',
          extra: { agentError: 'tv_unreachable' },
        });
      }
      if (mock.pairAnswer === 'refused' && typeof body?.['code'] === 'string') {
        return problem(route, {
          status: 502,
          kind: 'command-failed',
          extra: { agentError: 'invalid_code' },
        });
      }
      return json(route, 200, { ok: true, latencyMs: 40 });
    }

    if (method === 'GET' && path === '/state') {
      if (mock.stateGate) await mock.stateGate;
      return json(route, 200, chosen?.state ?? mock.state);
    }
    if (method === 'GET' && path === '/shortcuts') {
      if (mock.shortcutsGate) await mock.shortcutsGate;
      return json(route, 200, chosen?.shortcuts ?? mock.shortcuts);
    }

    if (path === '/power/schedule') {
      if (method === 'GET') return json(route, 200, mock.powerSchedule);
      if (method === 'PUT') {
        const version = mock.powerSchedule.active?.['version'];
        if ((version ?? null) !== (body?.['version'] ?? null))
          return problem(route, { status: 409, kind: 'conflict' });
        const active = {
          id: 'agendamento',
          dueAtUtc: body?.['dueAtUtc'],
          timeZone: body?.['timeZone'],
          status: 'pending',
          result: null,
          reason: null,
          version: typeof version === 'number' ? version + 1 : 1,
        };
        mock.powerSchedule.active = active;
        return json(route, 200, active);
      }
      if (method === 'DELETE') {
        if (url.searchParams.get('version') !== String(mock.powerSchedule.active?.['version']))
          return problem(route, { status: 409, kind: 'conflict' });
        mock.powerSchedule.active = null;
        return route.fulfill({ status: 204 });
      }
    }

    if (method === 'POST' && path === '/wake') {
      if (mock.wakeFailure) return problem(route, mock.wakeFailure);
      return route.fulfill({ status: 202 });
    }

    // O sinal de presença ("alguém tocou na tela"): a API o exige com a permissão de controlar e responde 202 sem corpo,
    // sempre (o espaçamento e a entrega ao agente são dela). Fica em `requests`, para os testes afirmarem quem o manda.
    if (method === 'POST' && path === '/presence') {
      return route.fulfill({ status: 202 });
    }

    if (method === 'PATCH' && /^\/shortcuts\/[^/]+$/.test(path)) {
      const id = path.split('/')[2];
      const found = mock.shortcuts.find((s) => s.id === id);
      if (!found) return problem(route, { status: 404, kind: 'not-found' });
      if (typeof body?.['customLabel'] === 'string') {
        found.customLabel = body['customLabel'].trim() || null;
      }
      if (typeof body?.['enabled'] === 'boolean') found.enabled = body['enabled'];
      return json(route, 200, found);
    }

    // Como a API: a lista tem de ser uma permutação exata dos atalhos (a permissão de editar já foi conferida acima).
    if (method === 'PUT' && path === '/shortcuts/order') {
      if (mock.orderGate) await mock.orderGate;
      if (mock.orderFailure) return problem(route, mock.orderFailure);
      const ids = Array.isArray(body?.['ids']) ? (body['ids'] as string[]) : null;
      const known = new Set(mock.shortcuts.map((s) => s.id));
      if (
        !ids ||
        ids.length !== known.size ||
        new Set(ids).size !== ids.length ||
        ids.some((id) => !known.has(id))
      ) {
        return problem(route, { status: 400, kind: 'validation-failed' });
      }
      // Posições de 1 a n na ordem pedida, como a API; a lista guardada passa a ser essa (recarregar a tela a mantém).
      mock.shortcuts = ids.map((id, index) => ({
        ...mock.shortcuts.find((s) => s.id === id)!,
        position: index + 1,
      }));
      return json(route, 200, mock.shortcuts);
    }

    // Daqui para baixo são comandos para a TV.
    if (mock.commandFailure) return problem(route, mock.commandFailure);

    if (method === 'POST' && path === '/keys') {
      if (body?.['key'] === 'POWER')
        return problem(route, { status: 400, kind: 'validation-failed' });
      return json(route, 200, { ok: true, latencyMs: 40 });
    }
    if (method === 'POST' && path === '/power/off') {
      if (mock.powerOffGate) await mock.powerOffGate;
      return json(route, 200, {
        ok: true,
        latencyMs: 40,
        outcome: body?.['mode'] === 'safe' ? mock.powerOffOutcome : 'sent',
      });
    }
    if (method === 'POST' && path === '/power/on') {
      if (mock.powerOnGate) await mock.powerOnGate;
      if (mock.powerOnOutcome === null) return route.fulfill({ status: 202 });
      return json(route, 200, { ok: true, latencyMs: 40, outcome: mock.powerOnOutcome });
    }
    if (method === 'POST' && path === '/settings/open') {
      // Como a API: só as duas telas da lista fechada; um agente que não as abre é 409.
      if (body?.['screen'] !== 'WIFI' && body?.['screen'] !== 'SETTINGS') {
        return problem(route, { status: 400, kind: 'validation-failed' });
      }
      if (mock.settingsAnswer === 'unsupported') {
        return problem(route, { status: 409, kind: 'settings-unsupported' });
      }
      return json(route, 200, { ok: true, latencyMs: 40 });
    }
    if (method === 'POST' && path === '/text') {
      return json(route, 200, { ok: true, latencyMs: 40 });
    }
    if (method === 'POST' && path === '/cleanup') {
      if (mock.cleanupGate) await mock.cleanupGate;
      return json(route, 200, mock.cleanupResult);
    }
    if (method === 'GET' && path === '/cleanup/latest') {
      // Sem limpeza gravada a API responde 204, e a tela não mostra nada.
      return route.fulfill({ status: 204 });
    }
    if (method === 'POST' && path === '/adb/rebind') {
      return json(route, 200, { ok: true, latencyMs: 40 });
    }
    if (method === 'POST' && path === '/shortcuts/refresh') {
      return json(route, 200, { ok: true, latencyMs: 40 });
    }
    const launch = /^\/shortcuts\/([^/]+)\/launch$/.exec(path);
    if (method === 'POST' && launch) {
      const found = mock.shortcuts.find((s) => s.id === launch[1]);
      if (!found) return problem(route, { status: 404, kind: 'not-found' });
      // Como a API: só o app que saiu da TV é recusado; estar fora do controle não impede de abrir.
      if (!found.installed) return problem(route, { status: 409, kind: 'shortcut-disabled' });
      return json(route, 200, { ok: true, latencyMs: 40 });
    }

    return route.fulfill({ status: 404 });
  });

  return mock;
}

/**
 * As rotas de várias TVs. Devolve `true` quando respondeu. Escrever é do administrador e pede a confirmação com a passkey
 * (`identity.stepUpValid`, que a API deixa valer alguns minutos para a ação), como o `PUT /config/agent`; criar com um computador que já tem TV é 409.
 */
async function handleTvs(
  route: Route,
  mock: TvMock,
  identity: IdentityMock,
  request: TvRequest,
): Promise<boolean> {
  const { method, path, body } = request;
  const tvs = mock.tvs!;
  const owner = identity.role === 'owner';
  // O dono de uma TV é quem pareou o PC dela; o administrador do simulador é dono de todas.
  const owns = (tv: MockTv) => owner || mock.ownPcs.some((pc) => pc.slug === tv.agentSlug);

  if (method === 'GET' && path === '/tvs') {
    const items = visibleTvs(mock, identity).map((tv) => ({
      id: tv.id,
      name: tv.name,
      isDefault: tv.isDefault,
      ...(owns(tv) ? { agentSlug: tv.agentSlug } : {}),
      kind: tv.kind,
      online: tv.online,
      capabilities: tv.capabilities,
      allowBackgroundAppClosing: tv.allowBackgroundAppClosing ?? false,
      permissionNeeded: tv.permissionNeeded ?? false,
      link: tv.link,
      isOwner: tv.isOwner,
      appOnly: tv.appOnly,
      away: tv.away,
      nickname: tv.nickname,
      // A API manda sempre os dois; sem o nome padrão, a tela lê a resposta como a de uma API antiga.
      standardName: tv.nickname === undefined ? undefined : tv.name,
      sharedBy: tv.sharedBy,
      until: tv.until,
    }));
    await json(route, 200, { items });
    return true;
  }

  // Os PCs da própria conta, cada um com a TV que controla; `null` sem TV ou com uma que a conta não vê.
  if (method === 'GET' && path === '/config/agent') {
    const visible = visibleTvs(mock, identity);
    const agents = mock.ownPcs.map((pc) => ({
      ...pc,
      platform: 'windows',
      tvId: visible.find((tv) => tv.agentSlug === pc.slug)?.id ?? null,
    }));
    await json(route, 200, { agents });
    return true;
  }

  // Procurar e trocar de TV: o administrador, ou a conta que pareou o PC; o PC de outra pessoa é como um que não existe.
  const reaches = (slug: string) => owner || mock.ownPcs.some((pc) => pc.slug === slug);

  // As TVs que o computador achou na rede dele (leva uns segundos de verdade).
  if (method === 'GET' && path === '/tvs/nearby') {
    const agent = new URL(route.request().url()).searchParams.get('agent') ?? '';
    if (!reaches(agent)) {
      await problem(route, { status: 404, kind: 'not-found' });
      return true;
    }
    if (mock.nearbyGate) await mock.nearbyGate;
    await json(route, 200, mock.nearby[agent] ?? { status: 'ok', items: [] });
    return true;
  }

  // O PC passa a controlar a TV escolhida: a próxima procura já a mostra como a dele.
  if (method === 'POST' && path === '/tvs/nearby/select') {
    const { agentSlug, tvId } = (route.request().postDataJSON() ?? {}) as Record<string, string>;
    if (!reaches(agentSlug)) {
      await problem(route, { status: 404, kind: 'not-found' });
      return true;
    }
    const list = mock.nearby[agentSlug];
    if (list) list.items = list.items.map((item) => ({ ...item, controlled: item['id'] === tvId }));
    await json(route, 200, {
      status: list?.items.some((item) => item['id'] === tvId) ? 'ok' : 'not_found',
    });
    return true;
  }

  // Aceitar um link: vale uma vez, e toda recusa é a mesma resposta.
  if (method === 'POST' && path === '/share-links/accept') {
    const link = mock.shareLinks.find((item) => item.secret === body?.['secret']);
    const shared = tvs.find((tv) => tv.id === link?.tvId);
    const me = accountOf(identity);
    if (!link || !shared || !me) {
      await problem(route, { status: 410, kind: 'tv-share-link-invalid' });
      return true;
    }
    mock.shareLinks.splice(mock.shareLinks.indexOf(link), 1);
    mock.members[shared.id] = [...new Set([...(mock.members[shared.id] ?? []), me])];
    await json(route, 200, { tvId: shared.id, name: shared.name });
    return true;
  }

  const members = /^\/tvs\/([^/]+)\/members$/.exec(path);
  if (members) {
    await handleMembers(route, mock, identity, request, members[1]);
    return true;
  }

  const target = /^\/tvs(?:\/([^/]+)(\/cleanup-reports|\/apps|\/focus-catalog)?)?$/.exec(path);
  if (!target) return false;
  if (!owner) {
    await problem(route, { status: 403, kind: 'forbidden' });
    return true;
  }

  // As TVs que cada conta pedida vê (a mesma regra de `visibleTvs`, aqui por conta e não pela sessão aberta).
  if (method === 'GET' && target[1] === 'access') {
    const asked = new URL(route.request().url()).searchParams.getAll('userId');
    const items = asked.map((userId) => {
      const own = tvs.filter((tv) => (mock.members[tv.id] ?? []).includes(userId));
      const visible = own.length > 0 ? own : tvs.filter((tv) => tv.isDefault);
      return { userId, tvIds: visible.map((tv) => tv.id) };
    });
    await json(route, 200, { items });
    return true;
  }
  const writes = method !== 'GET';
  if (writes && !identity.stepUpValid) {
    await problem(route, {
      status: 403,
      kind: 'step-up-required',
      extra: { code: 'step_up_required', action: 'tv.bind-agent' },
    });
    return true;
  }
  const summary = (tv: MockTv) => ({
    id: tv.id,
    name: tv.name,
    isDefault: tv.isDefault,
    agentSlug: tv.agentSlug,
    kind: tv.kind,
    online: tv.online,
    capabilities: tv.capabilities,
    allowBackgroundAppClosing: tv.allowBackgroundAppClosing ?? false,
    focusModeEnabled: tv.focusModeEnabled ?? false,
    focusClosesBackground: tv.focusClosesBackground ?? false,
    autoMaintenanceEnabled: tv.autoMaintenanceEnabled ?? true,
    permissionNeeded: tv.permissionNeeded ?? false,
  });
  const found = target[1] ? tvs.find((tv) => tv.id === target[1]) : undefined;

  if (!target[1] && method === 'POST') {
    const agentSlug = String(body?.['agentSlug'] ?? '');
    const name = String(body?.['name'] ?? '').trim();
    if (!agentSlug || !name) {
      await problem(route, { status: 400, kind: 'validation-failed' });
      return true;
    }
    if (tvs.some((tv) => tv.agentSlug === agentSlug)) {
      await problem(route, { status: 409, kind: 'agent-in-use' });
      return true;
    }
    const created: MockTv = {
      id: `tv-${tvs.length + 1}-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      name,
      isDefault: false,
      agentSlug,
      kind: null,
      online: false,
      capabilities: [],
    };
    tvs.push(created);
    await json(route, 200, summary(created));
    return true;
  }

  if (!found) {
    await problem(route, { status: 404, kind: 'not-found' });
    return true;
  }

  // Juntar: o registro do celular vira a TV do computador, com o nome que o dono escolheu e as pessoas das duas.
  const into = tvs.find((tv) => tv.id === body?.['sameAs']);
  if (!target[2] && method === 'PATCH' && into) {
    if (body?.['nameFrom'] === found.id) into.name = found.name;
    mock.tvs = tvs.filter((tv) => tv.id !== found.id);
    const people = [...(mock.members[into.id] ?? []), ...(mock.members[found.id] ?? [])];
    mock.members[into.id] = [...new Set(people)];
    delete mock.members[found.id];
    await json(route, 200, summary(into));
    return true;
  }

  if (!target[2] && method === 'PATCH') {
    const slug = body?.['agentSlug'];
    if (typeof slug === 'string' && tvs.some((tv) => tv.id !== found.id && tv.agentSlug === slug)) {
      await problem(route, { status: 409, kind: 'agent-in-use' });
      return true;
    }
    if (typeof body?.['name'] === 'string') found.name = body['name'].trim();
    if (typeof slug === 'string') found.agentSlug = slug;
    if (typeof body?.['allowBackgroundAppClosing'] === 'boolean') {
      found.allowBackgroundAppClosing = body['allowBackgroundAppClosing'];
    }
    if (typeof body?.['focusModeEnabled'] === 'boolean') {
      found.focusModeEnabled = body['focusModeEnabled'];
    }
    if (typeof body?.['focusClosesBackground'] === 'boolean') {
      found.focusClosesBackground = body['focusClosesBackground'];
    }
    if (Array.isArray(body?.['focusPackages'])) {
      const list = (body['focusPackages'] as string[]).slice().sort();
      const same = JSON.stringify(list) === JSON.stringify([...FOCUS_DEFAULTS].sort());
      found.focusPackages = same ? undefined : list;
    }
    if (typeof body?.['autoMaintenanceEnabled'] === 'boolean') {
      found.autoMaintenanceEnabled = body['autoMaintenanceEnabled'];
    }
    await json(route, 200, summary(found));
    return true;
  }

  if (!target[2] && method === 'DELETE') {
    if (found.isDefault) {
      await problem(route, { status: 409, kind: 'default-tv' });
      return true;
    }
    mock.tvs = tvs.filter((tv) => tv.id !== found.id);
    delete mock.members[found.id];
    await route.fulfill({ status: 204 });
    return true;
  }

  if (target[2] === '/apps' && method === 'GET') {
    const items = (found.shortcuts ?? [])
      .filter((shortcut) => shortcut.installed)
      .map((shortcut) => ({
        package: shortcut.package,
        label: shortcut.customLabel ?? shortcut.tvLabel ?? shortcut.package,
      }));
    await json(route, 200, { items });
    return true;
  }

  if (target[2] === '/focus-catalog' && method === 'GET') {
    await json(route, 200, {
      packages: found.focusPackages ?? FOCUS_DEFAULTS,
      defaults: FOCUS_DEFAULTS,
      isCustom: found.focusPackages !== undefined,
    });
    return true;
  }

  if (target[2] === '/cleanup-reports' && method === 'GET') {
    await json(route, 200, { items: found.cleanupReports ?? [] });
    return true;
  }

  return false;
}

/**
 * Quem usa uma TV: só de quem é dono dela (a TV de outra conta é como uma que não existe). Mudar as pessoas pede a
 * confirmação: a passkey do administrador, a senha das outras contas.
 */
async function handleMembers(
  route: Route,
  mock: TvMock,
  identity: IdentityMock,
  { method, body }: TvRequest,
  tvId: string,
): Promise<void> {
  const owner = identity.role === 'owner';
  const tv = mock.tvs?.find((item) => item.id === tvId);
  if (!tv || !(owner || mock.ownPcs.some((pc) => pc.slug === tv.agentSlug))) {
    return problem(route, { status: 404, kind: 'not-found' });
  }
  if (method === 'PUT') {
    if (!identity.stepUpValid) {
      return problem(route, {
        status: 403,
        kind: 'step-up-required',
        extra: { code: 'step_up_required', action: owner ? 'tv.bind-agent' : 'devices.pair-self' },
      });
    }
    mock.members[tv.id] = Array.isArray(body?.['userIds']) ? (body['userIds'] as string[]) : [];
  }
  const userIds = mock.members[tv.id] ?? [];
  const members = userIds
    .filter((userId) => mock.names[userId])
    .map((userId) => ({ userId, displayName: mock.names[userId] }));
  return json(route, 200, { userIds, members });
}

/**
 * `EventSource` falso: o servidor de teste não fala SSE, então a página recebe um objeto que o teste comanda
 * (`emitSse`). O navegador de verdade só entra em cena para o que importa: o app abrir a conexão pelo caminho
 * certo (sem token na URL), reagir aos eventos nomeados e reabrir depois de um erro.
 */
export async function installFakeEventSource(page: Page): Promise<void> {
  await page.addInitScript(() => {
    interface Fake extends EventTarget {
      url: string;
      closed: boolean;
    }
    const sources: Fake[] = [];
    // Com `holding`, as conexões novas ficam em "conectando" até `release()`: o teste vê o estado intermediário sem
    // correr contra a volta rápida do app (de 200 a 500 ms depois do corte).
    let holding = false;
    const held: (() => void)[] = [];
    class FakeEventSource extends EventTarget {
      readonly CONNECTING = 0;
      readonly OPEN = 1;
      readonly CLOSED = 2;
      readyState = 0;
      closed = false;
      onopen: ((this: EventSource, ev: Event) => unknown) | null = null;
      onmessage: ((this: EventSource, ev: MessageEvent) => unknown) | null = null;
      onerror: ((this: EventSource, ev: Event) => unknown) | null = null;
      constructor(
        readonly url: string,
        readonly withCredentials = false,
      ) {
        super();
        sources.push(this);
        const open = () => {
          if (this.closed) return;
          this.readyState = 1;
          this.dispatchEvent(new Event('open'));
        };
        if (holding) held.push(open);
        else setTimeout(open, 0);
      }
      close(): void {
        this.closed = true;
        this.readyState = 2;
      }
    }
    Object.assign(window, {
      EventSource: FakeEventSource,
      __sse: {
        sources,
        urls: () => sources.map((source) => source.url),
        open: () => sources.filter((source) => !source.closed).length,
        emit(type: string, data: unknown) {
          for (const source of sources) {
            if (!source.closed) {
              source.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }));
            }
          }
        },
        fail(hold: boolean) {
          holding = hold;
          for (const source of sources) {
            if (!source.closed) source.dispatchEvent(new Event('error'));
          }
        },
        release() {
          holding = false;
          for (const open of held.splice(0)) open();
        },
      },
    });
  });
}

/** Entrega um evento nomeado do fluxo (`tv.state`, `tv.shortcuts`, `tv.watchdog`) a todas as conexões abertas. */
export async function emitSse(page: Page, type: string, data: unknown): Promise<void> {
  await page.evaluate(
    ([name, payload]) =>
      (window as unknown as { __sse: { emit(t: string, d: unknown): void } }).__sse.emit(
        name as string,
        payload,
      ),
    [type, data] as const,
  );
}

/**
 * Corta as conexões abertas do fluxo. Com `holdReconnect`, a conexão que o app abrir em seguida fica em "conectando"
 * até `releaseSse`.
 */
export async function failSse(page: Page, { holdReconnect = false } = {}): Promise<void> {
  await page.evaluate(
    (hold) => (window as unknown as { __sse: { fail(hold: boolean): void } }).__sse.fail(hold),
    holdReconnect,
  );
}

/** Deixa abrir as conexões seguradas por `failSse(page, { holdReconnect: true })`. */
export async function releaseSse(page: Page): Promise<void> {
  await page.evaluate(() => (window as unknown as { __sse: { release(): void } }).__sse.release());
}

export async function sseUrls(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __sse: { urls(): string[] } }).__sse.urls());
}

/** Quantas conexões do fluxo seguem abertas agora (as fechadas pelo app ficam de fora). */
export async function openStreams(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { __sse: { open(): number } }).__sse.open());
}

/**
 * Espera o fluxo da TV ficar pronto para o `emitSse`: uma só conexão aberta, e a última com o endereço da TV em uso. Na
 * primeira visita o app abre sem id e reabre com ele quando a lista chega; um evento entregue antes disso se perderia. A
 * TV esperada é a padrão do mock (ou a primeira por nome); sem lista de TVs, o endereço sem id. `tvId` diz outra (a
 * conta não vê a padrão, a pessoa escolheu outra) ou `null` (a lista não pôde ser lida).
 */
export async function waitForTvStream(
  page: Page,
  mock: TvMock,
  { tvId, timeout }: { tvId?: string | null; timeout?: number } = {},
): Promise<void> {
  const fallback = [...(mock.tvs ?? [])].sort(
    (a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name),
  )[0]?.id;
  const expected = tvId === undefined ? (fallback ?? null) : tvId;
  await expect
    .poll(async () => ({ open: await openStreams(page), last: (await sseUrls(page)).at(-1) }), {
      timeout,
    })
    .toEqual({ open: 1, last: tvStreamUrl(expected) });
}

/** O endereço do fluxo, sem id ou com o da TV. */
export function tvStreamUrl(tvId: string | null = null): string {
  return tvId ? `/api/v1/tv/events?tvId=${tvId}` : '/api/v1/tv/events';
}
