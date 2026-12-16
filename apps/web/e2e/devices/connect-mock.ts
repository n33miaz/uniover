import { BrowserContext, Route } from '@playwright/test';

/**
 * A parte da API que liga a página de conectar ao computador que sai dela, dividida entre vários navegadores: o celular e o PC
 * do mesmo teste falam com a mesma `ConnectHub`.
 */
export class ConnectHub {
  /** Códigos na tela dos computadores e o nome de cada um. */
  readonly codes = new Map<string, string>();
  /** O computador que saiu de cada instalação. */
  readonly sessions = new Map<string, { id: string; name: string } | null>();
  readonly tickets = new Map<string, string>();
  readonly undone: string[] = [];
  /** As chamadas que ligam ou confirmam algo, para o teste contar leituras e toques. */
  readonly calls: string[] = [];
  /** Falso: nada prova que o computador é de quem leu o código, e a API pede a confirmação. */
  nearby = false;
  /** Quando o computador entrou, para medir quanto cada tela demora. */
  connectedAt = 0;
  private waiting: (() => void)[] = [];

  connect(code: string): { id: string; name: string } | null {
    const name = this.codes.get(code);
    if (!name) return null;
    this.codes.delete(code);
    const pc = { id: `pc-${name}`, name };
    const open = [...this.sessions].filter(([, linked]) => linked === null);
    if (open.length === 1) this.link(open[0][0], pc);
    return pc;
  }

  link(session: string, pc: { id: string; name: string }): void {
    this.sessions.set(session, pc);
    this.connectedAt = Date.now();
    this.waiting.splice(0).forEach((wake) => wake());
  }

  changed(limitMs: number): Promise<void> {
    return new Promise((wake) => {
      this.waiting.push(wake);
      setTimeout(wake, limitMs);
    });
  }
}

const json = (route: Route, body: unknown) =>
  route
    .fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    .catch(() => undefined); // A página fechou ou mudou enquanto a resposta esperava.

const problem = (route: Route, status: number, kind: string) =>
  route.fulfill({
    status,
    headers: { 'content-type': 'application/problem+json' },
    body: JSON.stringify({ type: `https://uniover.app/problems/${kind}`, title: kind, status }),
  });

export async function mockConnectApi(context: BrowserContext, hub: ConnectHub): Promise<void> {
  await context.route('**/api/v1/devices/pairing/connect', (route) => {
    hub.calls.push('connect');
    const code = String(route.request().postDataJSON().userCode).replace('-', '');
    if (!hub.nearby) return problem(route, 409, 'pairing-confirmation-required');
    const pc = hub.connect(code);
    return pc ? json(route, pc) : problem(route, 404, 'pairing-not-found');
  });
  await context.route('**/api/v1/devices/connect/undo/*', (route) => {
    hub.undone.push(decodeURIComponent(route.request().url().split('/').pop()!));
    return route.fulfill({ status: 204 });
  });
  await context.route('**/api/v1/devices/connect/sessions', (route) => {
    const id = `install-${hub.sessions.size + 1}`;
    hub.sessions.set(id, null);
    return json(route, { id, expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
  });
  await context.route('**/api/v1/devices/connect/sessions/*/ticket', (route) => {
    const ticket = `bilhete-${hub.tickets.size + 1}`;
    hub.tickets.set(ticket, route.request().url().split('/').at(-2)!);
    return json(route, { ticket, expiresIn: 60 });
  });
  await context.route('**/api/v1/devices/connect/sessions/*?wait=*', async (route) => {
    const id = new URL(route.request().url()).pathname.split('/').pop()!;
    if (!hub.sessions.has(id)) return problem(route, 404, 'pairing-not-found');
    if (!hub.sessions.get(id)) await hub.changed(5_000);
    const computer = hub.sessions.get(id);
    return json(route, computer ? { status: 'connected', computer } : { status: 'waiting' });
  });
}
