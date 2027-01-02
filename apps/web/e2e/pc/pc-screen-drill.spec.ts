import type { Page, Response } from '@playwright/test';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { expect, test as baseTest } from '../fixtures';
import { AGENT_PYTHON, Child, agentPythonExists, spawnAgentPython } from './agent-process';
import { leavePcModule } from './real-screen-rtc';
import { openModule } from '../home/open-module';

/**
 * The drill of the PC screen on the real link: the API on Kestrel with Postgres (`PcScreenDrillHost`), the agent's `run`
 * with `aiortc` and its screen process (`tests/screen_drill_agent.py`) and the built app in Chromium. Nothing between
 * them is mocked; only the Windows desktop is: the picture is synthetic and carries the time it was taken.
 *
 * The screen opens once and goes through six interruptions, one after the other. After each, a picture counts only when
 * it was taken after the interruption, so a frozen last frame never passes. In five of them it also has to come from a
 * screen session opened after the interruption. The renewal keeps the session it finds: there the pictures are watched
 * until past the time the agent keeps a screen without a channel, and the app must not open the screen again.
 *
 * Opt-in with `UNIOVER_E2E_SCREEN_DRILL=1` (`pc-screen-drill.yml` sets it). Needs `uv sync` in `apps/agent`, the built
 * integration tests of the API, and Docker or a local Postgres (`UNIOVER_TEST_POSTGRES`). Once asked for, a missing part
 * fails the drill instead of skipping it.
 */

const ASKED = process.env['UNIOVER_E2E_SCREEN_DRILL'] === '1';
const API_TESTS =
  process.env['UNIOVER_E2E_API_TESTS'] ??
  resolve(
    __dirname,
    '../../../api/tests/UniOver.IntegrationTests/bin/Debug/net10.0/UniOver.IntegrationTests.dll',
  );
const API_HOST = 'UniOver.IntegrationTests.Devices.PcControl.PcScreenDrillHost';
const WEB_ROOT = resolve(__dirname, '../../dist/web/browser');

/** The shortest life the agent accepts for the direct channel; the app renews it 30 s before the end. */
const CHANNEL_LIFE_SECONDS = 60;
const RENEWAL_WITHIN_MS = 45_000;
/** How long the agent keeps a screen without a channel (`DirectSettings.screen_keep_seconds`). */
const SCREEN_KEEP_MS = 20_000;
/**
 * How long the pictures are watched past that time: more than the limit of the renewal, so a screen that ends only then
 * fails too. The whole window ends before the next renewal, about 30 s after this one.
 */
const PAST_KEEP_MS = 7_000;
/** Longer than the 30 s after which a hidden page closes the channel and the screen (`DIRECT_HIDDEN_GRACE_MS`). */
const HIDDEN_MS = 35_000;
const AWAY_MS = 3_000;
const AGENT_DOWN_MS = 1_000;
/** A step waits this much past its limit, to report how long the picture really took. */
const PATIENCE_MS = 60_000;

interface Step {
  readonly name: string;
  /** The longest time without a new picture. */
  readonly limitMs: number;
  /** The step fails on the code of today: the measured fact. It then has to fail, and to lose this mark once it passes. */
  readonly knownFailure?: string;
}

const STEPS = {
  drop: { name: 'the direct link drops', limitMs: 20_000 },
  renewal: { name: 'the link is renewed at the end of its life', limitMs: 5_000 },
  background: { name: 'back from the background after the limit', limitMs: 10_000 },
  reopen: { name: 'the person leaves the screen and opens it again', limitMs: 10_000 },
  /** 3 s are fixed (1.5 s of check, 1.5 s before the next channel); opening both links takes about 1 s more. */
  network: { name: 'the link drops as the phone changes network', limitMs: 5_000 },
  restart: { name: 'the agent restarts', limitMs: 20_000 },
} as const satisfies Record<string, Step>;

interface Picture {
  /** When the agent took it and when the app had it on screen (ms since the epoch, the same clock). */
  readonly taken: number;
  readonly shown: number;
}

interface Offer {
  readonly screen: boolean;
  readonly asked: number;
  readonly answered: number;
}

const test = baseTest.extend({
  launchOptions: async ({ launchOptions, browserName }, use) => {
    await use({
      ...launchOptions,
      args: browserName === 'chromium' ? ['--disable-features=WebRtcHideLocalIpsWithMdns'] : [],
    });
  },
});

test.use({ serviceWorkers: 'block' });

/** Reads the time off the canvas every 50 ms and keeps each different picture on show. */
async function watchPictures(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const [columns, rows, checkBits] = [8, 6, 6];
    const seen: { taken: number; shown: number }[] = [];
    (window as unknown as { __pictures: typeof seen }).__pictures = seen;
    const read = (): number | null => {
      const canvas = document.querySelector<HTMLCanvasElement>('canvas[aria-label="Tela do PC"]');
      if (!canvas || canvas.width < 64 || canvas.getClientRects().length === 0) return null;
      const context = canvas.getContext('2d');
      if (!context) return null;
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      let taken = 0;
      let check = 0;
      for (let cell = 0; cell < columns * rows; cell++) {
        const x = Math.floor((((cell % columns) + 0.5) * canvas.width) / columns);
        const y = Math.floor(((Math.floor(cell / columns) + 0.5) * canvas.height) / rows);
        const bit = (data[(y * canvas.width + x) * 4] ?? 0) > 127 ? 1 : 0;
        if (cell < columns * rows - checkBits) taken = taken * 2 + bit;
        else check = check * 2 + bit;
      }
      return taken > 0 && taken % 61 === check ? taken : null;
    };
    setInterval(() => {
      const taken = read();
      if (taken !== null && taken !== seen.at(-1)?.taken) seen.push({ taken, shown: Date.now() });
    }, 50);
  });
}

const pictures = (page: Page): Promise<Picture[]> =>
  page.evaluate(() => (window as unknown as { __pictures?: Picture[] }).__pictures ?? []);

/** As in the other tests: the browser of the drill cannot really go to the background. */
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

/** The offers the API accepted, in order. */
function watchOffers(page: Page): Offer[] {
  const offers: Offer[] = [];
  page.on('response', (response: Response) => {
    const request = response.request();
    if (!response.ok() || !request.url().endsWith('/api/v1/pc/rtc/offer')) return;
    const body = request.postDataJSON() as { scopes?: string[] } | null;
    const { startTime } = request.timing();
    offers.push({
      screen: body?.scopes?.includes('screen') ?? false,
      asked: Math.round(startTime),
      answered: Date.now(),
    });
  });
  return offers;
}

async function until<T>(
  read: () => Promise<T | null> | T | null,
  limitMs: number,
): Promise<T | null> {
  const end = Date.now() + limitMs;
  for (;;) {
    const found = await read();
    if (found !== null || Date.now() > end) return found;
    await new Promise((done) => setTimeout(done, 100));
  }
}

let folder = '';
let api: Child | null = null;
let agent: Child | null = null;

function startAgent(): Child {
  agent = new Child(
    spawnAgentPython(['-m', 'tests.screen_drill_agent'], {
      UNIOVER_SCREEN_DRILL_DIR: folder,
      UNIOVER_PC_DIRECT_MAX_LIFETIME_SECONDS: String(CHANNEL_LIFE_SECONDS),
    }),
  );
  return agent;
}

interface ApiReady {
  readonly url: string;
  readonly email: string;
  readonly password: string;
}

async function startApi(): Promise<ApiReady> {
  const started = new Child(
    spawn('dotnet', [API_TESTS, '-class', API_HOST], {
      env: {
        ...process.env,
        UNIOVER_SCREEN_DRILL_DIR: folder,
        UNIOVER_SCREEN_DRILL_WEBROOT: WEB_ROOT,
      },
      stdio: ['ignore', 'pipe', 'ignore'],
    }),
  );
  api = started;
  let ended = false;
  void started.exited.then(() => (ended = true));
  const file = join(folder, 'api.json');
  await until(() => (existsSync(file) || ended ? true : null), 180_000);
  if (!existsSync(file)) throw new Error(`the API did not start:\n${started.lines.join('\n')}`);
  return JSON.parse(readFileSync(file, 'utf8')) as ApiReady;
}

/** The longest time without a new picture from `from` to the first one of the new session, both included. */
function longestWait(seen: readonly Picture[], from: number, first: Picture): number {
  const times = [from, ...seen.map(({ shown }) => shown).filter((at) => at > from), first.shown]
    .filter((at) => at <= first.shown)
    .sort((a, b) => a - b);
  return Math.max(...times.slice(1).map((at, index) => at - (times[index] ?? at)));
}

/** The longest time without a new picture from `from` to `end`, the wait after the last picture included. */
function longestGap(seen: readonly Picture[], from: number, end: number): number {
  const shown = seen
    .filter((picture) => picture.taken > from && picture.shown <= end)
    .map((picture) => picture.shown);
  const times = [from, ...shown, end];
  return Math.max(...times.slice(1).map((at, index) => at - (times[index] ?? at)));
}

test.describe('the PC screen on the real link', () => {
  test.skip(
    ({ browserName }) => !ASKED || browserName !== 'chromium',
    'the drill runs with UNIOVER_E2E_SCREEN_DRILL=1, on Chromium',
  );
  // One attempt: a second one would hide a screen that comes back only sometimes.
  test.describe.configure({ retries: 0 });

  test.afterEach(async () => {
    await agent?.kill();
    const log = join(folder, 'agent', 'logs', 'agent.log');
    if (test.info().status !== test.info().expectedStatus && existsSync(log)) {
      console.log(readFileSync(log, 'utf8').split('\n').slice(-60).join('\n'));
    }
    if (api) writeFileSync(join(folder, 'stop'), '');
    await api?.exitCode(60_000).catch(() => api?.kill());
    [agent, api] = [null, null];
  });

  test('a new picture arrives after each interruption', async ({ page }, testInfo) => {
    test.setTimeout(12 * 60_000);
    expect(agentPythonExists(), `no agent environment at ${AGENT_PYTHON}`).toBe(true);
    expect(existsSync(API_TESTS), `the API tests are not built at ${API_TESTS}`).toBe(true);
    // Kept with the results of the test: the log of the agent is there.
    folder = testInfo.outputPath('drill');
    mkdirSync(folder, { recursive: true });
    const { url, email, password } = await startApi();
    startAgent();

    // A part that never answers fails here, not at the limit of the whole test.
    page.setDefaultTimeout(30_000);
    await watchPictures(page);
    const offers = watchOffers(page);
    await page.goto(`${url}/entrar`);
    await page.getByLabel('E-mail').fill(email);
    await page.getByLabel('Senha', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    // The first sign-in of an account asks for its name.
    await page.getByRole('button', { name: 'Continuar', exact: true }).click();
    await page
      .getByRole('heading', { name: 'Como devemos te chamar?' })
      .waitFor({ state: 'hidden' });
    // The drill starts with the PC on: opened before the agent ever connected, the app stays on the mouse.
    await page.goto(`${url}/pc`);
    await page
      .getByRole('status')
      .filter({ hasText: 'Conectado, direto' })
      .waitFor({ timeout: PATIENCE_MS });
    await page.locator('a[href$="pc/tela"]').click();

    /** The first picture taken after `from`, in a screen session opened after it. */
    const newPicture = (from: number, waitMs: number) =>
      until(async () => {
        const session = offers.find(({ screen, asked }) => screen && asked >= from);
        if (!session) return null;
        const seen = await pictures(page);
        return seen.find(({ taken }) => taken > Math.max(from, session.answered)) ?? null;
      }, waitMs);

    expect(await newPicture(0, PATIENCE_MS), 'the screen never opened').not.toBeNull();

    const results: { step: Step; ms: number | null }[] = [];
    /** Keeps the result; `works` tells whether the screen still brings pictures. */
    const finish = async (step: Step, ms: number | null, works: boolean): Promise<void> => {
      results.push({ step, ms });
      const took = ms === null ? 'no new picture' : `${ms} ms`;
      console.log(`[drill] ${step.name}: ${took} (limit ${step.limitMs} ms)`);
      if (works) return;
      // The next step starts from a screen that works.
      const again = Date.now();
      await page.reload();
      expect(await newPicture(again, PATIENCE_MS), `no screen after "${step.name}"`).not.toBeNull();
    };
    const run = async (step: Step, interrupt: () => Promise<number>): Promise<void> => {
      const from = await interrupt();
      const first = await newPicture(from, step.limitMs + PATIENCE_MS);
      const ms = first && longestWait(await pictures(page), from, first);
      await finish(step, ms, first !== null);
    };

    await run(STEPS.drop, async () => {
      writeFileSync(join(folder, 'cut'), '');
      return Date.now();
    });

    const open = offers.length;
    const renewal = await until(
      () => offers.slice(open).find(({ screen }) => !screen) ?? null,
      RENEWAL_WITHIN_MS,
    );
    expect(renewal, 'the app did not renew the channel').not.toBeNull();
    const { asked, answered } = renewal!;
    const end = answered + SCREEN_KEEP_MS + PAST_KEEP_MS;
    await page.waitForTimeout(end - Date.now());
    const seen = await pictures(page);
    const reopened = offers.filter((offer) => offer.screen && offer.asked >= asked).length;
    const works = longestGap(seen, end - STEPS.renewal.limitMs, end) < STEPS.renewal.limitMs;
    await finish(STEPS.renewal, longestGap(seen, asked, end), works);
    expect.soft(reopened, 'the app opened the screen again at the renewal').toBe(0);

    await run(STEPS.background, async () => {
      await setHidden(page, true);
      await page.waitForTimeout(HIDDEN_MS);
      await setHidden(page, false);
      return Date.now();
    });

    await run(STEPS.reopen, async () => {
      await leavePcModule(page);
      await page.waitForTimeout(AWAY_MS);
      const back = Date.now();
      await openModule(page, 'pc');
      await page.locator('a[href$="pc/tela"]').click();
      return back;
    });

    // Over a minute after the first cut: a channel that stalls again sooner waits longer to open.
    await run(STEPS.network, async () => {
      writeFileSync(join(folder, 'cut'), '');
      const from = Date.now();
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      return from;
    });

    await run(STEPS.restart, async () => {
      const down = Date.now();
      await agent?.kill();
      await page.waitForTimeout(AGENT_DOWN_MS);
      startAgent();
      return down;
    });

    const summary = process.env['GITHUB_STEP_SUMMARY'];
    if (summary) {
      const rows = results.map(
        ({ step, ms }) =>
          `| ${step.name} | ${ms ?? 'no new picture'} | ${step.limitMs} | ${step.knownFailure ?? ''} |`,
      );
      const head = [
        '| Step | Longest wait (ms) | Limit (ms) | Known failure |',
        '|---|---|---|---|',
      ];
      appendFileSync(summary, [...head, ...rows, ''].join('\n'));
    }
    for (const { step, ms } of results) {
      const passed = ms !== null && ms <= step.limitMs;
      expect
        .soft(passed, `${step.name}: ${ms ?? 'no new picture'} ms, limit ${step.limitMs} ms`)
        .toBe(step.knownFailure === undefined);
    }
  });
});
