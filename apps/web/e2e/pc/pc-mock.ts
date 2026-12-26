import type { BrowserContext, Route } from '@playwright/test';
import type { IdentityMock } from '../auth/identity-mock';
import { ALL_PERMISSIONS } from '../auth/identity-mock';
import { missingIdempotencyKey } from '../idempotency-guard';

export interface PcRequest {
  readonly method: string;
  readonly path: string;
  readonly body: Record<string, unknown> | null;
  /** The PC the request names; `null` when it leaves the default to the API. */
  readonly pcId: string | null;
}

export interface PcStatusBody {
  available: boolean;
  online: boolean;
  apps: { id: string; label: string }[];
  /** O que o agente do PC declarou além do básico (ex.: `pc.key.v2`); sem isso, é um agente antigo. */
  capabilities?: string[];
  /** O volume que o agente avisou (`pc.volume.v1`); sem isso, a API devolve `null` (sem leitura). */
  volume?: { level: number; muted: boolean } | null;
  /** A família do sistema do PC (do `hello`): os rótulos Win, ⌘ ou Super. */
  system?: 'windows' | 'macos' | 'linux';
  /** Os ajustes do mouse do Windows do PC (`pc.mouse.v1`), só lidos. */
  mouse?: { acceleration: boolean; speed: number };
  /** O desligamento agendado que espera no PC (`pc.power.schedule.v1`). */
  schedule?: { countdownId: string; at: string } | null;
  agentId?: string;
  name?: string;
  pcs?: {
    agentId: string;
    name: string;
    online: boolean;
    current: boolean;
    /** What the sharing of computers says of each one; an API from before it sends none of these. */
    shared?: boolean;
    ownerName?: string;
    scopes?: string[];
  }[];
}

export interface PcFailure {
  readonly status: number;
  readonly kind: string;
  readonly extra?: Record<string, unknown>;
}

/** A request to wake a PC that is off through another one that is connected. */
export interface PcWakeRequest {
  /** The PC to wake. */
  readonly pcId: string;
  /** The connected PC that sends the packet. */
  readonly helperId: unknown;
}

export interface PcMock {
  readonly requests: PcRequest[];
  /** Os pedidos que a API real recusaria com 403 por falta da permissão `module:pc` (a tela nunca deveria fazê-los). */
  readonly denied: PcRequest[];
  status: PcStatusBody;
  /** The answer for a request that names a PC; `null` is a PC the account does not have (404). Default: `status`. */
  statusOf: ((pcId: string) => PcStatusBody | null) | null;
  /** O que o PC faz ao fechar a tampa, na tomada e na bateria (`pc.power.lid.v1`). */
  readonly lid: { ac: string; dc: string };
  /** Falha dos comandos (não da leitura do estado). */
  commandFailure: PcFailure | null;
  /** Se definida, a falha acima vale só para os comandos que ela aceita (ex.: só o `DOWN` do botão). */
  failOnly: ((request: PcRequest) => boolean) | null;
  /** A falha da oferta do canal direto (`/rtc/offer`); sem ela, a API simulada responde como a real (com resposta e token). */
  rtcOfferFailure: PcFailure | null;
  /** A falha só da oferta da tela (a que leva `parentSessionId`): o canal direto do PC abre normalmente. */
  screenOfferFailure: PcFailure | null;
  /** The PC that answers `/files/*` (see `files-fake.ts`); without it those routes do not exist. */
  files: ((request: PcRequest) => Promise<PcFailure | object | null>) | null;
  /** The requests to wake a PC that reached the API with a valid session, refused ones included. */
  readonly wakes: PcWakeRequest[];
  /** The refusal of the request to wake a PC; without it the API answers 204 (the packet left). */
  wakeFailure: PcFailure | null;
  /** Espera, em milissegundos, antes de cada comando responder (a ida e volta real até o PC é de 200 a 460 ms). */
  commandDelayMs: number;
  /**
   * Os comandos (tudo que não é a leitura do estado), por rota. O `seq` do contador comum dos pedidos de clique, tecla, texto e
   * mídia fica de fora (use `seqs`): o resto do corpo é o de sempre. O do movimento segue no corpo.
   */
  sent(path: string): Record<string, unknown>[];
  /** Os números (`seq`) que os pedidos da rota levaram, na ordem em que chegaram. */
  seqs(path: string): unknown[];
}

const PROBLEM_BASE = 'https://uniover.app/problems/';

export const READY: PcStatusBody = {
  available: true,
  online: true,
  apps: [
    { id: 'navegador', label: 'Navegador' },
    { id: 'notas', label: 'Notas' },
  ],
};

function problem(route: Route, failure: PcFailure) {
  return route.fulfill({
    status: failure.status,
    headers: { 'content-type': 'application/problem+json' },
    body: JSON.stringify({
      type: PROBLEM_BASE + failure.kind,
      title: failure.kind,
      status: failure.status,
      ...failure.extra,
    }),
  });
}

/** O que a conta da sessão aberta pode fazer, pela mesma regra do `/me` do mock de identidade. */
function permissionsOf(identity: IdentityMock): readonly string[] {
  const guest = identity.role === 'guest' ? identity.guests.at(-1) : undefined;
  return guest ? (guest.permissions ?? identity.guestPermissions) : ALL_PERMISSIONS;
}

/**
 * Simula a API do controle do PC no formato da real: login obrigatório, a permissão `module:pc` em toda rota, 204 nos
 * comandos e as mesmas regras de confirmação (suspender e desligar só valem com `confirm: true`). Nada é enviado a um PC.
 */
export async function mockPcApi(context: BrowserContext, identity: IdentityMock): Promise<PcMock> {
  const mock: PcMock = {
    requests: [],
    denied: [],
    status: { ...READY, apps: [...READY.apps] },
    statusOf: null,
    lid: { ac: 'sleep', dc: 'sleep' },
    commandFailure: null,
    failOnly: null,
    commandDelayMs: 0,
    rtcOfferFailure: null,
    screenOfferFailure: null,
    files: null,
    wakes: [],
    wakeFailure: null,
    sent: (path) =>
      mock.requests
        .filter((r) => r.method === 'POST' && r.path === path)
        .map((r) => {
          const body = r.body ?? {};
          if (path === '/pointer' || !('seq' in body)) return body;
          const rest = { ...body };
          delete rest.seq;
          delete rest.epoch;
          return rest;
        }),
    seqs: (path) =>
      mock.requests
        .filter((r) => r.method === 'POST' && r.path === path)
        .map((r) => (r.body ?? {})['seq']),
  };

  await context.route('**/api/v1/pc/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace('/api/v1/pc', '');
    const pcId = url.searchParams.get('pcId');
    const method = request.method();
    const headers = request.headers();
    const isJson = (headers['content-type'] ?? '').startsWith('application/json');
    const body = isJson ? (request.postDataJSON() as Record<string, unknown> | null) : null;
    const entry: PcRequest = { method, path, body, pcId };

    if (identity.offline) return route.abort('internetdisconnected');
    const bearer = headers['authorization']?.replace(/^Bearer /, '');
    if (!bearer || !identity.issuedTokens.includes(bearer)) {
      return problem(route, { status: 401, kind: 'unauthenticated' });
    }
    mock.requests.push(entry);
    if (!permissionsOf(identity).includes('module:pc')) {
      mock.denied.push(entry);
      return problem(route, { status: 403, kind: 'forbidden' });
    }

    const named = pcId !== null && mock.statusOf ? mock.statusOf(pcId) : mock.status;
    if (named === null) return problem(route, { status: 404, kind: 'not-found' });
    if (method === 'GET' && path === '/status') {
      return route.fulfill({
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(named),
      });
    }
    // A escolha da tampa: ler e trocar devolvem o que vale agora.
    if (path === '/power/lid') {
      if (mock.commandFailure) return problem(route, mock.commandFailure);
      Object.assign(mock.lid, body);
      return route.fulfill({
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...mock.lid, at: '2026-11-14T12:00:00Z' }),
      });
    }
    if (path.startsWith('/files/') && mock.files) {
      if (!permissionsOf(identity).includes('pc:files')) {
        mock.denied.push(entry);
        return problem(route, { status: 403, kind: 'forbidden' });
      }
      const answer = await mock.files(entry);
      if (answer === null) return route.fulfill({ status: 204 });
      if ('kind' in answer) return problem(route, answer);
      return route.fulfill({
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(answer),
      });
    }
    if (method !== 'POST') return problem(route, { status: 404, kind: 'not-found' });
    // O canal direto: só a sinalização passa pela API (o SDP da resposta é de mentira; o par é o falso do teste).
    if (path === '/rtc/offer') {
      if (mock.rtcOfferFailure) return problem(route, mock.rtcOfferFailure);
      if (mock.screenOfferFailure && body?.['parentSessionId']) {
        return problem(route, mock.screenOfferFailure);
      }
      return route.fulfill({
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sessionId: body?.['parentSessionId']
            ? '0192f1e4-screen-0001'
            : '0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e01',
          sdp: 'v=0\r\nANSWER',
          token: 'token-de-teste-0123456789abcdefghijklmnop',
          scopes: Array.isArray(body?.['scopes']) ? body['scopes'] : ['pc'],
          expiresInSeconds: 30,
        }),
      });
    }
    if (path.startsWith('/rtc/')) return route.fulfill({ status: 204 });
    if (mock.commandDelayMs > 0) await new Promise((r) => setTimeout(r, mock.commandDelayMs));
    if (mock.commandFailure && (!mock.failOnly || mock.failOnly(entry))) {
      return problem(route, mock.commandFailure);
    }
    if (path === '/volume' && body) {
      // O agente executa e avisa o nível de agora (`pc.volume.state.v1`); a API o devolve na leitura do estado.
      const now = mock.status.volume ?? { level: 0, muted: false };
      mock.status.volume = {
        level: typeof body['level'] === 'number' ? body['level'] : now.level,
        muted: typeof body['muted'] === 'boolean' ? body['muted'] : now.muted,
      };
    }
    if (
      path === '/power' &&
      ['SLEEP', 'SHUTDOWN', 'RESTART', 'LOGOFF', 'HIBERNATE'].includes(String(body?.['action']))
    ) {
      if (body?.['confirm'] !== true) return problem(route, { status: 400, kind: 'validation' });
    }
    if (path === '/power' && typeof body?.['delaySeconds'] === 'number') {
      const at = new Date(Date.now() + body['delaySeconds'] * 1000).toISOString();
      mock.status.schedule = { countdownId: '0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e10', at };
      return route.fulfill({
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(mock.status.schedule),
      });
    }
    if (path === '/power' && body?.['action'] === 'CANCEL_SHUTDOWN') mock.status.schedule = null;
    return route.fulfill({ status: 204 });
  });

  // Waking a PC belongs to the devices API: administrator only, and the helper is another PC.
  await context.route('**/api/v1/devices/agents/*/wake', async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const method = request.method();
    const headers = request.headers();

    if (identity.offline) return route.abort('internetdisconnected');
    if (method !== 'POST') return problem(route, { status: 405, kind: 'method-not-allowed' });
    const bearer = headers['authorization']?.replace(/^Bearer /, '');
    if (!bearer || !identity.issuedTokens.includes(bearer)) {
      return problem(route, { status: 401, kind: 'unauthenticated' });
    }
    const pcId = decodeURIComponent(pathname.split('/').at(-2) ?? '');
    const body = request.postDataJSON() as Record<string, unknown> | null;
    const helperId = body?.['helperId'];
    mock.wakes.push({ pcId, helperId });
    if (identity.role !== 'owner') return problem(route, { status: 403, kind: 'forbidden' });
    if (missingIdempotencyKey(method, pathname, headers)) {
      return problem(route, { status: 400, kind: 'idempotency-key-required' });
    }
    if (typeof helperId !== 'string' || helperId === pcId) {
      return problem(route, { status: 400, kind: 'validation' });
    }
    if (mock.wakeFailure) return problem(route, mock.wakeFailure);
    return route.fulfill({ status: 204 });
  });

  return mock;
}
