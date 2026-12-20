import type { BrowserContext, Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { Child, spawnAgentPython } from './agent-process';

/**
 * The real screen worker session used by the real WebRTC rehearsals: the agent's `ScreenSession` with its `aiortc` peer,
 * fed by a flat synthetic image instead of the desktop capture (see `pc-screen-rtc-real.spec.ts`).
 */

// Cor lisa do quadro sintético: o que o app pinta no `canvas` precisa tê-la fora da marca de medição (canto superior).
const COLOR = { r: 29, g: 155, b: 100 };
export const COLOR_TOLERANCE = 40;
export const SCREEN_SESSION = '0192f1e4-0000-7000-8000-00000000a002';

// A sessão de tela do worker sem o que depende do desktop (bandeja, DPI, captura e medição de memória). Lê a oferta na
// primeira linha da entrada e responde numa linha JSON, como o worker; imprime `auth ok`/`auth refused` quando o app se
// autentica no canal, `frame` a cada quadro codificado e `bye` quando a sessão termina. O fim da entrada também encerra
// a sessão.
export const WORKER_SCRIPT = `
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

export interface Rehearsal {
  readonly worker: { child: Child | null };
  /** Every worker started by this rehearsal, oldest first (one per screen offer). */
  readonly children: Child[];
  /** How many screen offers reached the route. */
  offers: number;
  /** O token que o app recebe; por padrão, o mesmo que o worker espera. */
  appToken?: string;
}

/** Entrega a oferta da tela ao worker real; a do controle segue para a API simulada (e o dublê). */
export async function routeScreenOffer(
  context: BrowserContext,
  maxLifetimeSeconds = 80,
): Promise<Rehearsal> {
  const rehearsal: Rehearsal = { worker: { child: null }, children: [], offers: 0 };
  await context.route('**/api/v1/pc/rtc/offer', async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown> | null;
    if (!body?.['parentSessionId']) return route.fallback();
    rehearsal.offers += 1;
    const token = randomBytes(24).toString('hex');
    const started = new Child(spawnAgentPython(['-c', WORKER_SCRIPT]));
    rehearsal.worker.child = started;
    rehearsal.children.push(started);
    const offer = { sdp: body['sdp'], token, tokenTtlSeconds: 30, maxLifetimeSeconds };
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
export async function paintedPixel(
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

export function nearColor(pixel: { r: number; g: number; b: number } | null): boolean {
  return (
    pixel !== null &&
    Math.abs(pixel.r - COLOR.r) <= COLOR_TOLERANCE &&
    Math.abs(pixel.g - COLOR.g) <= COLOR_TOLERANCE &&
    Math.abs(pixel.b - COLOR.b) <= COLOR_TOLERANCE
  );
}
