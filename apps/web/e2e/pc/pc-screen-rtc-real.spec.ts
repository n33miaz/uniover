import type { BrowserContext, Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, test as baseTest } from '../fixtures';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import {
  AGENT_PYTHON,
  Child,
  STEP_TIMEOUT_MS,
  agentPythonExists,
  spawnAgentPython,
} from './agent-process';
import { mockPcApi } from './pc-mock';
import { realRtcSkipReason } from './real-screen-gate';
import { installFakeRtc } from './rtc-fake';

/**
 * Ensaio real da negociação da tela do PC, sem janela e sem capturar o desktop: o WebRTC do Chromium de verdade negocia
 * com a sessão de tela do worker de verdade (`ScreenSession` com o par `aiortc`), com SCTP, autenticação por token,
 * protocolo de quadros e encerramento reais. De mentira ficam a API (rotas do Playwright), o canal de controle do PC (o
 * dublê de `rtc-fake.ts`), a captura (uma imagem lisa passada pelo codificador JPEG real do worker) e a bandeja (a
 * visualização não pede confirmação). A captura do monitor e a bandeja reais ficam em `pc-screen-real.spec.ts`.
 *
 * O agente só coleta 127.0.0.1 e o Chromium oferece o próprio endereço privado da rede local: o tráfego não sai desta
 * máquina. Opt-in com `UNIOVER_E2E_REAL_RTC=1` (o mesmo gate de `pc-direct-real.spec.ts`), precisa do ambiente do agente.
 */

// Cor lisa do quadro sintético: o que o app pinta no `canvas` precisa tê-la fora da marca de medição (canto superior).
const COLOR = { r: 29, g: 155, b: 100 };
const COLOR_TOLERANCE = 40;
const SCREEN_SESSION = '0192f1e4-0000-7000-8000-00000000a002';

const test = baseTest.extend({
  launchOptions: async ({ browserName }, use) => {
    await use({
      args: browserName === 'chromium' ? ['--disable-features=WebRtcHideLocalIpsWithMdns'] : [],
    });
  },
});

test.use({ serviceWorkers: 'block' });

// A sessão de tela do worker sem o que depende do desktop (bandeja, DPI, captura e medição de memória). Lê a oferta na
// primeira linha da entrada e responde numa linha JSON, como o worker; imprime `auth ok`/`auth refused` quando o app se
// autentica no canal, `frame` a cada quadro codificado e `bye` quando a sessão termina. O fim da entrada também encerra
// a sessão.
const WORKER_SCRIPT = `
import asyncio, contextlib, json, sys, threading
from PIL import Image
from uniover_agent.adapters import pc_direct_aiortc, pc_screen_worker
from uniover_agent.adapters.pc_screen_monitors import Monitor
from uniover_agent.adapters.pc_screen_worker import Offer, Probes, ScreenSession, encode_frame
from uniover_agent.core.pc import lan

def say(*parts):
    print(*parts, flush=True)

async def main(line):
    pc_direct_aiortc._loaded["aiortc"] = pc_direct_aiortc._import_aiortc()
    import aioice.ice
    aioice.ice.get_host_addresses = lambda use_ipv4, use_ipv6: ["127.0.0.1"]
    lan.ALLOW_LOOPBACK = True
    image = Image.new("RGB", (640, 360), (${COLOR.r}, ${COLOR.g}, ${COLOR.b}))

    def capture(request, previous_crc):
        frame = encode_frame(image, request, previous_crc)
        if frame.jpeg is not None:
            say("frame")
        return frame

    pc_screen_worker.capture_frame = capture
    pc_screen_worker.private_bytes = lambda: 42_000_000
    authenticate = ScreenSession.authenticate

    def spy_authenticate(self, token):
        authenticate(self, token)
        say("auth ok" if self.authorized else "auth refused")

    ScreenSession.authenticate = spy_authenticate
    probes = Probes(
        monitors=lambda: [Monitor(0, 0, 0, 640, 360, True)],
        cursor=lambda: (320, 180),
        state=lambda: "ok",
    )
    loop = asyncio.get_running_loop()
    pipe_closed = asyncio.Event()

    def wait_eof():
        while sys.stdin.readline():
            pass
        loop.call_soon_threadsafe(pipe_closed.set)

    threading.Thread(target=wait_eof, daemon=True).start()
    offer = Offer.parse(line.encode())
    reply = lambda data: say(json.dumps(data))
    await ScreenSession(offer).run(offer, pipe_closed, reply, contextlib.nullcontext, probes)
    say("bye")

asyncio.run(main(sys.stdin.readline()))
`;

function skipReason(browserName: string): string | null {
  return realRtcSkipReason({
    env: process.env,
    browserName,
    agentPythonExists: agentPythonExists(),
    agentPython: AGENT_PYTHON,
  });
}

let worker: Child | null = null;

interface Rehearsal {
  readonly worker: { child: Child | null };
  /** O token que o app recebe; por padrão, o mesmo que o worker espera. */
  appToken?: string;
}

/** Entrega a oferta da tela ao worker real; a do controle segue para a API simulada (e o dublê). */
async function routeScreenOffer(context: BrowserContext): Promise<Rehearsal> {
  const rehearsal: Rehearsal = { worker: { child: null } };
  await context.route('**/api/v1/pc/rtc/offer', async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown> | null;
    if (!body?.['parentSessionId']) return route.fallback();
    const token = randomBytes(24).toString('hex');
    const started = new Child(spawnAgentPython(['-c', WORKER_SCRIPT]));
    worker = started;
    rehearsal.worker.child = started;
    const offer = { sdp: body['sdp'], token, tokenTtlSeconds: 30, maxLifetimeSeconds: 80 };
    started.process.stdin?.write(`${JSON.stringify(offer)}\n`);
    const answer = JSON.parse(await started.line(/^\{/)) as Record<string, unknown>;
    if (typeof answer['sdp'] !== 'string') {
      return route.fulfill({ status: 502, body: JSON.stringify(answer) });
    }
    return route.fulfill({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId: SCREEN_SESSION,
        sdp: answer['sdp'],
        token: rehearsal.appToken ?? token,
        scopes: ['screen'],
        expiresInSeconds: 30,
      }),
    });
  });
  return rehearsal;
}

/** O pixel (em 0–255) de um ponto relativo do que o app pintou no `canvas` da tela. */
async function paintedPixel(
  page: Page,
  x: number,
  y: number,
): Promise<{ r: number; g: number; b: number } | null> {
  return page.locator('canvas[aria-label="Tela do PC"]').evaluate(
    (canvas: HTMLCanvasElement, point) => {
      if (canvas.width < 16 || canvas.height < 16) return null;
      const context = canvas.getContext('2d');
      if (!context) return null;
      const [r, g, b] = context.getImageData(
        Math.floor(canvas.width * point.x),
        Math.floor(canvas.height * point.y),
        1,
        1,
      ).data;
      return { r, g, b };
    },
    { x, y },
  );
}

function nearColor(pixel: { r: number; g: number; b: number } | null): boolean {
  return (
    pixel !== null &&
    Math.abs(pixel.r - COLOR.r) <= COLOR_TOLERANCE &&
    Math.abs(pixel.g - COLOR.g) <= COLOR_TOLERANCE &&
    Math.abs(pixel.b - COLOR.b) <= COLOR_TOLERANCE
  );
}

async function openScreen(page: Page): Promise<void> {
  await page.goto('/pc/tela');
  const open = page.getByRole('button', { name: 'Ver a tela' });
  await expect(open).toBeEnabled();
  await page.evaluate(() => {
    (window as unknown as Record<string, unknown>)['__rtcRealNext'] = true;
  });
  await open.click();
}

/** A sessão do worker terminou sozinha: `bye`, código 0 e nenhum erro respondido. */
async function expectCleanEnd(child: Child | null): Promise<void> {
  expect(child).not.toBeNull();
  expect(await child?.exitCode()).toBe(0);
  expect(child?.lines.at(-1)).toBe('bye');
  expect(child?.lines.filter((line) => line.includes('"error"'))).toEqual([]);
}

test.describe('tela do PC com WebRTC real do navegador e do worker (/pc/tela)', () => {
  test.skip(({ browserName }) => skipReason(browserName) !== null, 'ensaio real indisponível');

  test.beforeEach(async ({ context, page }) => {
    const identity = await mockIdentityApi(context);
    identity.loggedIn = true;
    const pc = await mockPcApi(context, identity);
    pc.status = { ...pc.status, capabilities: ['pc.rtc.v1', 'pc.screen.v1'] };
    await mockTvApi(context, identity);
    await installFakeEventSource(page);
    // O dublê assume o controle do PC; só a conexão marcada (a da tela) recebe o RTCPeerConnection de verdade.
    await page.addInitScript(() => {
      (window as unknown as Record<string, unknown>)['__nativeRtc'] = window.RTCPeerConnection;
    });
    await installFakeRtc(page);
    await page.addInitScript(() => {
      const w = window as unknown as Record<string, unknown>;
      const Fake = w['RTCPeerConnection'] as new (config?: unknown) => unknown;
      const Native = w['__nativeRtc'] as new (config?: unknown) => unknown;
      w['RTCPeerConnection'] = function (config?: unknown) {
        if (w['__rtcRealNext'] === true) {
          w['__rtcRealNext'] = false;
          return new Native(config);
        }
        return new Fake(config);
      };
    });
  });

  test.afterEach(async () => {
    await worker?.kill();
    worker = null;
  });

  test('negocia de verdade, pinta o quadro do worker e o worker encerra quando o app para', async ({
    context,
    page,
  }) => {
    test.setTimeout(90_000);
    const rehearsal = await routeScreenOffer(context);
    await openScreen(page);

    await expect(page.locator('canvas[aria-label="Tela do PC"]')).toBeVisible({
      timeout: STEP_TIMEOUT_MS,
    });
    await expect
      .poll(async () => nearColor(await paintedPixel(page, 0.5, 0.5)), {
        timeout: STEP_TIMEOUT_MS,
        message: 'o quadro do worker não chegou ao canvas com a cor sintética',
      })
      .toBe(true);
    expect(nearColor(await paintedPixel(page, 0.88, 0.88))).toBe(true);
    expect(rehearsal.worker.child?.lines).toContain('auth ok');
    expect(rehearsal.worker.child?.lines).toContain('frame');

    await page.getByRole('button', { name: 'Parar' }).click();
    await expect(page.getByRole('button', { name: 'Ver a tela' })).toBeVisible();
    await expectCleanEnd(rehearsal.worker.child);
  });

  test('com o token errado o worker fecha o canal sem enviar quadro', async ({ context, page }) => {
    test.setTimeout(90_000);
    const rehearsal = await routeScreenOffer(context);
    rehearsal.appToken = randomBytes(24).toString('hex');
    await openScreen(page);

    await expect.poll(() => rehearsal.worker.child !== null).toBe(true);
    // O canal abriu e o token chegou ao worker: quem fecha é a recusa, não uma negociação que não conectou.
    await rehearsal.worker.child?.line(/^auth (ok|refused)$/);
    await expectCleanEnd(rehearsal.worker.child);
    expect(rehearsal.worker.child?.lines).toContain('auth refused');
    expect(rehearsal.worker.child?.lines).not.toContain('frame');
  });
});
