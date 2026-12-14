import type { BrowserContext, Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, test as baseTest } from '../fixtures';
import { settle } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import {
  AGENT_PYTHON,
  Child,
  STEP_TIMEOUT_MS,
  agentPythonExists,
  spawnAgentPython,
} from './agent-process';
import { PcMock, mockPcApi } from './pc-mock';
import { realRtcSkipReason } from './real-screen-gate';

/**
 * Ensaio real do canal direto do PC (ponteiro, cliques e teclado): o WebRTC do Chromium de verdade negocia com o serviço
 * do canal direto do agente de verdade (`PcDirectService`, o par `aiortc` e os handlers do PC), com SCTP, token e sinais
 * de vida reais. De mentira ficam a API (rotas do Playwright) e o PC: um registro que só anota o que receberia, então nada
 * é digitado nem clicado nesta máquina. O agente só coleta 127.0.0.1 e o Chromium oferece o próprio endereço privado
 * da rede local: os dois são desta máquina, então o tráfego não sai dela (mas o PC precisa ter esse endereço).
 *
 * Opt-in (`UNIOVER_E2E_REAL_RTC=1`, decidido em `real-screen-gate.ts`), precisa do ambiente do agente (`uv sync` em
 * `apps/agent`) e do Chromium; os demais testes do PC continuam com o dublê de `rtc-fake.ts`.
 */

const SESSION = '0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e01';

// O Chromium oferece o endereço da rede local, não um nome `.local` (o agente descarta os nomes da ofuscação mDNS).
const test = baseTest.extend({
  launchOptions: async ({ browserName }, use) => {
    await use({
      args: browserName === 'chromium' ? ['--disable-features=WebRtcHideLocalIpsWithMdns'] : [],
    });
  },
});

test.use({ serviceWorkers: 'block' });

// O agente do ensaio: o serviço do canal direto montado como nos testes do agente (`Lab`), com o par `aiortc` de
// verdade e um PC que só anota. Cada linha da entrada é uma oferta; a resposta sai numa linha JSON. Imprime
// `agent-ready`, `call <json>` a cada ação que chegaria ao PC, `closed <json>` quando o canal acaba e `bye` ao sair
// (entrada fechada).
const AGENT_SCRIPT = `
import asyncio, json, sys
from uniover_agent.adapters import pc_direct_aiortc
from uniover_agent.core.pc import lan
from tests.test_pc_direct import Lab

def say(*parts):
    print(*parts, flush=True)

async def main():
    pc_direct_aiortc._loaded["aiortc"] = pc_direct_aiortc._import_aiortc()
    import aioice.ice
    aioice.ice.get_host_addresses = lambda use_ipv4, use_ipv6: ["127.0.0.1"]
    lan.ALLOW_LOOPBACK = True
    lab = Lab(factory=pc_direct_aiortc.build_peer)
    shown = {"calls": 0, "closed": 0}

    def report():
        for call in lab.pc.calls[shown["calls"]:]:
            say("call", json.dumps(call))
        shown["calls"] = len(lab.pc.calls)
        for item in lab.closed[shown["closed"]:]:
            say("closed", json.dumps(item))
        shown["closed"] = len(lab.closed)

    async def watch():
        while True:
            report()
            await asyncio.sleep(0.05)

    watcher = asyncio.create_task(watch())
    say("agent-ready")
    while line := await asyncio.to_thread(sys.stdin.readline):
        offer = json.loads(line)
        try:
            answer = await lab.service.open(offer["sessionId"], offer["sdp"], offer["token"], offer["ttl"])
            say(json.dumps({"sdp": answer}))
        except Exception as exc:
            say(json.dumps({"error": type(exc).__name__}))
    watcher.cancel()
    await lab.aclose()
    report()
    say("bye")

asyncio.run(main())
`;

function skipReason(browserName: string): string | null {
  return realRtcSkipReason({
    env: process.env,
    browserName,
    agentPythonExists: agentPythonExists(),
    agentPython: AGENT_PYTHON,
  });
}

let identity: IdentityMock;
let pc: PcMock;
let agent: Child | null = null;

interface Rehearsal {
  readonly agent: Child;
  /** O token que o app recebe; por padrão, o mesmo que o agente espera. */
  appToken?: string;
}

/** Sobe o agente do ensaio e entrega a ele a oferta do canal de controle (a da tela segue para a API simulada). */
async function startAgent(context: BrowserContext): Promise<Rehearsal> {
  const started = new Child(spawnAgentPython(['-c', AGENT_SCRIPT]));
  agent = started;
  await started.line(/^agent-ready$/);
  const rehearsal: Rehearsal = { agent: started };
  await context.route('**/api/v1/pc/rtc/offer', async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown> | null;
    if (!body || body['parentSessionId']) return route.fallback();
    const token = randomBytes(24).toString('hex');
    const before = started.lines.length;
    started.process.stdin?.write(
      `${JSON.stringify({ sessionId: SESSION, sdp: body['sdp'], token, ttl: 30 })}\n`,
    );
    const answer = JSON.parse(await started.line(/^\{/, STEP_TIMEOUT_MS, before)) as Record<
      string,
      unknown
    >;
    if (typeof answer['sdp'] !== 'string') {
      return route.fulfill({ status: 409, body: JSON.stringify(answer) });
    }
    return route.fulfill({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId: SESSION,
        sdp: answer['sdp'],
        token: rehearsal.appToken ?? token,
        scopes: ['pc'],
        expiresInSeconds: 30,
      }),
    });
  });
  return rehearsal;
}

/** As ações que chegaram ao PC de mentira, na ordem (`["click", "LEFT", "DOWN"]`...). */
function calls(rehearsal: Rehearsal): unknown[][] {
  return rehearsal.agent.lines
    .filter((line) => line.startsWith('call '))
    .map((line) => JSON.parse(line.slice('call '.length)) as unknown[]);
}

const status = (page: Page) => page.getByRole('status').filter({ hasText: /Conectado|Sem/ });

async function openPc(page: Page): Promise<void> {
  await page.goto('/pc');
  await expect(page.getByRole('heading', { level: 1, name: 'Controle do PC' })).toBeVisible();
  await expect(status(page)).toContainText('Conectado');
  await settle(page);
}

async function dragPad(page: Page): Promise<void> {
  const box = (await page.locator('.pad').boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let step = 1; step <= 6; step++) await page.mouse.move(x + step * 12, y + step * 4);
  await page.mouse.up();
}

async function tapPad(page: Page): Promise<void> {
  await page.locator('.pad').click();
}

test.describe('canal direto do PC com navegador e agente reais (/pc)', () => {
  test.skip(({ browserName }) => skipReason(browserName) !== null, 'ensaio real indisponível');

  test.beforeEach(async ({ context, page }) => {
    identity = await mockIdentityApi(context);
    identity.loggedIn = true;
    pc = await mockPcApi(context, identity);
    pc.status = { ...pc.status, capabilities: ['pc.rtc.v1'] };
    await mockTvApi(context, identity);
    await installFakeEventSource(page);
  });

  test.afterEach(async () => {
    await agent?.kill();
    agent = null;
  });

  test('negocia de verdade e leva ponteiro, clique e texto ao PC, sem passar pela nuvem', async ({
    context,
    page,
  }) => {
    test.setTimeout(90_000);
    const rehearsal = await startAgent(context);
    await openPc(page);
    await expect(status(page)).toHaveText('Conectado, direto', { timeout: STEP_TIMEOUT_MS });

    // Sem clique ainda: nenhum comando leva o total do ponteiro, então o movimento só chega pelo canal `pointer`.
    await dragPad(page);
    await expect
      .poll(
        () =>
          calls(rehearsal)
            .filter((call) => call[0] === 'move')
            .reduce((total, call) => total + Number(call[1]), 0),
        { timeout: STEP_TIMEOUT_MS },
      )
      .toBeGreaterThan(0);
    expect(calls(rehearsal).filter((call) => call[0] !== 'move')).toEqual([]);

    await tapPad(page);
    await expect
      .poll(() => calls(rehearsal), { timeout: STEP_TIMEOUT_MS })
      .toContainEqual(['click', 'LEFT', 'CLICK']);

    await page
      .locator('app-pc-action-bar')
      .getByRole('button', { name: 'Teclado', exact: true })
      .click();
    const field = page.getByLabel('Digitar no PC');
    await expect(field).toBeFocused();
    await page.keyboard.insertText('ola');
    await expect
      .poll(
        () =>
          calls(rehearsal)
            .filter((call) => call[0] === 'text' || call[0] === 'edit')
            .map((call) => String(call[0] === 'text' ? call[1] : call[2]))
            .join(''),
        { timeout: STEP_TIMEOUT_MS },
      )
      .toBe('ola');

    // Tudo foi pelo canal direto: a nuvem só viu a oferta.
    expect(pc.sent('/click')).toEqual([]);
    expect(pc.sent('/pointer')).toEqual([]);
    expect(pc.sent('/text')).toEqual([]);
  });

  test('sair da tela do PC fecha o canal, o PC solta tudo e o agente encerra limpo', async ({
    context,
    page,
  }) => {
    test.setTimeout(90_000);
    const rehearsal = await startAgent(context);
    await openPc(page);
    await expect(status(page)).toHaveText('Conectado, direto', { timeout: STEP_TIMEOUT_MS });

    await page.evaluate(() => {
      window.history.pushState({}, '', '/');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await rehearsal.agent.line(/^closed /);
    await expect.poll(() => pc.sent(`/rtc/${SESSION}/close`).length).toBe(1);
    expect(calls(rehearsal).at(-1)).toEqual(['release_all']);

    rehearsal.agent.process.stdin?.end();
    expect(await rehearsal.agent.exitCode()).toBe(0);
    expect(rehearsal.agent.lines.at(-1)).toBe('bye');
  });

  test('com o token errado o agente fecha o canal e o app segue pela nuvem', async ({
    context,
    page,
  }) => {
    test.setTimeout(90_000);
    const rehearsal = await startAgent(context);
    rehearsal.appToken = randomBytes(24).toString('hex');
    await openPc(page);
    await rehearsal.agent.line(/^closed /);
    await expect(status(page)).toHaveText('Conectado', { timeout: STEP_TIMEOUT_MS });

    await dragPad(page);
    await tapPad(page);
    await expect.poll(() => pc.sent('/click').length).toBeGreaterThan(0);
    expect(calls(rehearsal).filter((call) => call[0] !== 'release_all')).toEqual([]);
  });
});
