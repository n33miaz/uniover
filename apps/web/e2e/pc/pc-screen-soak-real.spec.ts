import type { Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, test as baseTest } from '../fixtures';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { AGENT_PYTHON, STEP_TIMEOUT_MS, agentPythonExists } from './agent-process';
import { mockPcApi } from './pc-mock';
import { realRtcSkipReason } from './real-screen-gate';
import { routeScreenToNativeRtc } from './real-screen-rtc';
import { type Rehearsal, routeScreenOffer } from './real-screen-worker';

/**
 * Soak measurement of the live PC screen with the browser's real WebRTC and the agent's real screen worker (one worker
 * process per screen offer, as on the PC). It keeps the screen open across the server's 90 s screen session lifetime,
 * hides and shows the page, and kills the worker as an agent worker restart would, and it records every moment the
 * picture went away, every RTC state change and every offer. The numbers go to `soak.json` in the test output folder.
 *
 * Opt-in twice: `UNIOVER_E2E_REAL_RTC=1` (the real rehearsal gate) and `UNIOVER_E2E_SOAK=1`, because it runs for
 * minutes. `UNIOVER_E2E_SOAK_STEADY_S` sets the steady part (default 165 s, two renewals).
 */

const SOAK_ENV = 'UNIOVER_E2E_SOAK';
const LIFETIME_S = 90;
const STEADY_S = Number(process.env['UNIOVER_E2E_SOAK_STEADY_S'] ?? 165);
const HIDDEN_S = 5;
const AFTER_S = 30;

const test = baseTest.extend({
  launchOptions: async ({ browserName }, use) => {
    await use({
      args: browserName === 'chromium' ? ['--disable-features=WebRtcHideLocalIpsWithMdns'] : [],
    });
  },
});

test.use({ serviceWorkers: 'block' });

interface SoakEvent {
  readonly t: number;
  readonly kind: string;
  readonly detail?: string;
}

/** Samples what the person sees every 100 ms and logs the screen session's RTC events, in page time (ms). */
async function instrument(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    const events: { t: number; kind: string; detail?: string }[] = [];
    w['__soak'] = events;
    const log = (kind: string, detail?: string) =>
      events.push({ t: Math.round(performance.now()), kind, detail });
    // Wraps the browser's own class before `routeScreenToNativeRtc` keeps it for the screen session.
    const Native = w['RTCPeerConnection'] as new (config?: unknown) => RTCPeerConnection;
    w['RTCPeerConnection'] = function (config?: unknown) {
      const connection = new Native(config);
      log('rtc-new');
      connection.addEventListener('connectionstatechange', () =>
        log('rtc-state', connection.connectionState),
      );
      connection.addEventListener('iceconnectionstatechange', () =>
        log('ice-state', connection.iceConnectionState),
      );
      const create = connection.createDataChannel.bind(connection);
      connection.createDataChannel = (label: string, init?: RTCDataChannelInit) => {
        const channel = create(label, init);
        channel.addEventListener('open', () => log('channel-open'));
        channel.addEventListener('close', () => log('channel-close'));
        return channel;
      };
      return connection;
    };
    let last = '';
    setInterval(() => {
      const host = document.querySelector('app-pc-screen-page');
      const canvas = host?.querySelector('canvas');
      const stage = host?.querySelector<HTMLElement>('.stage');
      const image = !!canvas && canvas.width > 16 && !!stage && !stage.hidden;
      const loading = !!host?.querySelector('.loading');
      const reconnecting = !!host?.querySelector('.reconnecting');
      const notice = [...(host?.querySelectorAll('.note') ?? [])]
        .map((item) => item.textContent?.trim() ?? '')
        .join(' | ');
      const state = JSON.stringify({ image, loading, reconnecting, notice });
      if (state !== last) {
        last = state;
        log('view', state);
      }
    }, 100);
  });
}

async function setHidden(page: Page, hidden: boolean): Promise<void> {
  await page.evaluate((value) => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => (value ? 'hidden' : 'visible'),
    });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

async function mark(page: Page, kind: string): Promise<void> {
  await page.evaluate((name) => {
    const events = (window as unknown as Record<string, unknown>)['__soak'] as SoakEvent[];
    events.push({ t: Math.round(performance.now()), kind: name });
  }, kind);
}

interface Gap {
  readonly from: number;
  readonly ms: number;
  readonly during: string;
}

/** Every stretch without the picture after the first one, tagged with the scenario it started in. */
function gaps(events: readonly SoakEvent[]): Gap[] {
  const out: Gap[] = [];
  let seen = false;
  let lostAt: number | null = null;
  let scenario = 'steady';
  for (const event of events) {
    if (event.kind.startsWith('scenario:')) scenario = event.kind.slice('scenario:'.length);
    if (event.kind !== 'view') continue;
    const image = (JSON.parse(event.detail ?? '{}') as { image?: boolean }).image === true;
    if (image && !seen) seen = true;
    else if (!image && seen && lostAt === null) lostAt = event.t;
    else if (image && lostAt !== null) {
      out.push({ from: lostAt, ms: event.t - lostAt, during: scenario });
      lostAt = null;
    }
  }
  const end = events.at(-1)?.t;
  if (lostAt !== null && end !== undefined) {
    out.push({ from: lostAt, ms: end - lostAt, during: `${scenario} (never came back)` });
  }
  return out;
}

function count(events: readonly SoakEvent[], kind: string, detail?: string): number {
  return events.filter(
    (item) => item.kind === kind && (detail === undefined || item.detail === detail),
  ).length;
}

test.describe('soak of the live PC screen with real WebRTC (/pc/tela)', () => {
  test.skip(
    ({ browserName }) =>
      process.env[SOAK_ENV] !== '1' ||
      realRtcSkipReason({
        env: process.env,
        browserName,
        agentPythonExists: agentPythonExists(),
        agentPython: AGENT_PYTHON,
      }) !== null,
    `soak off: set ${SOAK_ENV}=1 with the real rehearsal gate`,
  );

  let rehearsal: Rehearsal | null = null;

  test.beforeEach(async ({ context, page }) => {
    const identity = await mockIdentityApi(context);
    identity.loggedIn = true;
    const pc = await mockPcApi(context, identity);
    pc.status = { ...pc.status, capabilities: ['pc.rtc.v1', 'pc.screen.v1'] };
    await mockTvApi(context, identity);
    await installFakeEventSource(page);
    await instrument(page);
    await routeScreenToNativeRtc(page);
  });

  test.afterEach(async () => {
    await Promise.all(rehearsal?.children.map((child) => child.kill()) ?? []);
    rehearsal = null;
  });

  test('records every picture drop across renewals, a hidden page and a worker restart', async ({
    context,
    page,
  }, testInfo) => {
    test.setTimeout((STEADY_S + HIDDEN_S + 2 * AFTER_S) * 1000 + 120_000);
    rehearsal = await routeScreenOffer(context, LIFETIME_S);
    await page.goto('/pc/tela');
    await expect(page.locator('canvas[aria-label="Tela do PC"]')).toBeVisible({
      timeout: STEP_TIMEOUT_MS,
    });
    await mark(page, 'scenario:steady');
    await page.waitForTimeout(STEADY_S * 1000);

    await mark(page, 'scenario:hidden');
    await setHidden(page, true);
    await page.waitForTimeout(HIDDEN_S * 1000);
    await setHidden(page, false);
    await page.waitForTimeout(AFTER_S * 1000);

    await mark(page, 'scenario:worker-restart');
    await rehearsal.children.at(-1)?.kill();
    await page.waitForTimeout(AFTER_S * 1000);
    await mark(page, 'end');

    const events = await page.evaluate(
      () => (window as unknown as Record<string, unknown>)['__soak'] as SoakEvent[],
    );
    const found = gaps(events);
    const summary = {
      lifetimeSeconds: LIFETIME_S,
      steadySeconds: STEADY_S,
      offers: rehearsal.offers,
      workers: rehearsal.children.length,
      pictureGaps: found,
      totalGapMs: found.reduce((sum, gap) => sum + gap.ms, 0),
      loadingShownAfterFirstFrame: events.filter(
        (item, index) =>
          item.kind === 'view' &&
          (JSON.parse(item.detail ?? '{}') as { loading?: boolean }).loading === true &&
          events.slice(0, index).some((before) => before.kind === 'scenario:steady'),
      ).length,
      rtcFailed: count(events, 'rtc-state', 'failed'),
      rtcDisconnected: count(events, 'rtc-state', 'disconnected'),
      channelCloses: count(events, 'channel-close'),
      events,
    };
    writeFileSync(testInfo.outputPath('soak.json'), JSON.stringify(summary, null, 2));
    console.log(JSON.stringify({ ...summary, events: undefined }));
  });
});
