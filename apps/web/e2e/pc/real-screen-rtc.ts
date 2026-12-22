import { BrowserContext, Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { Child, spawnAgentPython } from './agent-process';
import {
  type Rehearsal,
  SCREEN_SESSION,
  WORKER_SCRIPT,
  routeScreenOffer,
} from './real-screen-worker';
import { installFakeRtc } from './rtc-fake';

// Setup only: a loaded machine has taken more than 30 s to import the worker's modules.
const WORKER_START_TIMEOUT_MS = 60_000;

// Loads what the worker needs, says `ready` and only then runs the worker script, which waits for the offer.
const BOOT_SCRIPT = `
import sys, time
time.sleep(float(sys.argv[2]))
from PIL import Image
from uniover_agent.adapters import pc_direct_aiortc, pc_screen_worker
pc_direct_aiortc._import_aiortc()
print("ready", flush=True)
exec(sys.argv[1])
`;

/**
 * `routeScreenOffer` with the first worker already loaded when it resolves. The app gives a screen 20 s from the start of
 * the offer to the first message (`START_TIMEOUT_MS`) and does not retry a first opening, so a Python interpreter that
 * starts inside that window on a loaded machine leaves the canvas hidden for good. Later offers start their own worker.
 */
export async function routeReadyScreenOffer(
  context: BrowserContext,
  startupDelaySeconds = 0,
): Promise<Rehearsal> {
  const rehearsal = await routeScreenOffer(context);
  let standby: Child | null = new Child(
    spawnAgentPython(['-c', BOOT_SCRIPT, WORKER_SCRIPT, String(startupDelaySeconds)]),
  );
  rehearsal.children.push(standby);
  await context.route('**/api/v1/pc/rtc/offer', async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown> | null;
    const worker = standby;
    if (!body?.['parentSessionId'] || !worker) return route.fallback();
    standby = null;
    rehearsal.offers += 1;
    rehearsal.worker.child = worker;
    const token = randomBytes(24).toString('hex');
    const offer = { sdp: body['sdp'], token, tokenTtlSeconds: 30, maxLifetimeSeconds: 80 };
    worker.process.stdin?.write(`${JSON.stringify(offer)}\n`);
    const answer = JSON.parse(await worker.line(/^\{/)) as Record<string, unknown>;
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
  await standby.line(/^ready$/, WORKER_START_TIMEOUT_MS);
  return rehearsal;
}

/**
 * The PC control channel stays on the fake (`rtc-fake.ts`) and the screen session gets the browser's real
 * `RTCPeerConnection`. The screen opens by itself as soon as `/pc/tela` loads, so the choice cannot wait for a tap: each
 * connection is created on first use, from the label of its first data channel (`screen` for the screen session,
 * `pointer` for the control channel; both create a channel before anything else).
 */
export async function routeScreenToNativeRtc(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>)['__nativeRtc'] = window.RTCPeerConnection;
  });
  await installFakeRtc(page);
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    const Fake = w['RTCPeerConnection'] as new (config?: unknown) => object;
    const Native = w['__nativeRtc'] as new (config?: unknown) => object;
    w['RTCPeerConnection'] = function (config?: unknown) {
      let target: object | null = null;
      const pick = (label: string): object =>
        (target ??= label === 'screen' ? new Native(config) : new Fake(config));
      return new Proxy(
        {},
        {
          get(_, key) {
            if (key === 'createDataChannel' && target === null) {
              return (label: string, init?: RTCDataChannelInit) =>
                (pick(label) as RTCPeerConnection).createDataChannel(label, init);
            }
            const real = target ?? pick('');
            const value: unknown = Reflect.get(real, key, real);
            return typeof value === 'function' ? value.bind(real) : value;
          },
          set(_, key, value) {
            const real = target ?? pick('');
            return Reflect.set(real, key, value, real);
          },
        },
      );
    };
  });
}

/** Leaving the module (the header back link) is how the person ends the screen session now that it opens by itself. */
export async function leavePcModule(page: Page): Promise<void> {
  await page.getByRole('link', { name: 'Voltar ao Início' }).click();
  await page.locator('app-pc-page').waitFor({ state: 'detached' });
}
