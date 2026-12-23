import { ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { BrowserContext, Page } from '@playwright/test';
import { expect, test, waitForServiceWorkerControl } from '../fixtures';
import { injectRtcScreenFrame, injectRtcScreenMonitors, installFakeRtc } from '../pc/rtc-fake';

/**
 * Updates that nobody notices, in use and when they go wrong: a failed update leaves the working version in place and says
 * nothing, an update waits while a device is being controlled, and an opening reloads at most once. The cases where all goes
 * well are in `e2e/pwa/auto-update.spec.ts` and `entry-fresh.spec.ts`.
 *
 * The page clock (`context.clock`) jumps over the app's own waits (the check every minute, the guard of two minutes), so no
 * test sleeps. It is moved only while nothing is in progress: real work (a worker installing) runs in real time.
 */
const DIST = resolve(process.env['UPDATE_E2E_DIST'] ?? 'dist/web/browser');
// The new worker stores the whole shell (more than 200 files) before it can take over.
const SWITCH_TIMEOUT_MS = 45_000;
/** Past `UPDATE_POLL_MS`: the open app looks for a new version. */
const NEXT_CHECK_MS = 61_000;
/** Past `AUTO_APPLY_GUARD_MS`: a swap that did not finish may be tried again. */
const GUARD_MS = 2 * 60_000 + 1_000;
/** Past `UPDATE_ACTIVATE_TIMEOUT_MS`: the wait for a worker that does not take over ends. */
const ACTIVATE_WAIT_MS = 8_500;
/** Past `AUTO_APPLY_RETRY_MS`: one more automatic attempt. */
const RETRY_MS = 3_100;
/** `AUTO_APPLY_KEY` in `pwa-update.service.ts`: this window started an automatic swap. */
const AUTO_APPLY_KEY = 'uniover.update.auto-apply';
const LOADS_KEY = 'e2e.loads';
const NOTICE_KEY = 'e2e.notice-seen';

let child: ChildProcess;
let origin = '';
let control = '';

interface Deploy {
  version?: 'a' | 'b';
  broken?: 'none' | 'missing' | 'cut';
  deaf?: '0' | '1';
  owner?: '0' | '1';
}

async function deploy(change: Deploy): Promise<{ brokenHits: number }> {
  const response = await fetch(`${control}/set?${new URLSearchParams({ ...change })}`);
  return (await response.json()) as { brokenHits: number };
}

// One server per worker, whose version the tests switch: they run one after the other.
test.describe.configure({ mode: 'default', timeout: 120_000 });

test.beforeAll(async () => {
  // Making version `b` copies the whole build. It goes to the output folder, which Playwright empties at each run.
  test.setTimeout(180_000);
  const next = join(test.info().project.outputDir, `next-version-${randomUUID()}`);
  child = spawn(process.execPath, ['e2e/update/deploy-server.mjs', DIST, next], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const ready = await new Promise<string>((done, fail) => {
    child.on('error', fail);
    child.on('exit', (code) => fail(new Error(`the deploy server ended with ${code}`)));
    createInterface({ input: child.stdout! }).once('line', done);
  });
  const info = JSON.parse(ready) as { port: number; control: number };
  origin = `http://localhost:${info.port}`;
  control = `http://localhost:${info.control}`;
});

test.afterAll(() => {
  child?.removeAllListeners('exit');
  child?.kill();
});

test.beforeEach(async ({ context }) => {
  await deploy({ version: 'a', broken: 'none', deaf: '0', owner: '0' });
  await context.clock.install();
  // Per window, across reloads: how many documents it loaded and whether any update notice ever existed.
  await context.addInitScript(
    ([loads, notice]) => {
      if (window !== window.top) return;
      sessionStorage.setItem(loads, String(Number(sessionStorage.getItem(loads) ?? 0) + 1));
      new MutationObserver(() => {
        if (
          document.querySelector(
            'app-update-banner .banner, app-update-banner [role="alertdialog"]',
          )
        )
          sessionStorage.setItem(notice, '1');
      }).observe(document, { childList: true, subtree: true });
    },
    [LOADS_KEY, NOTICE_KEY],
  );
});

const homeCards = (page: Page) => page.locator('article.card');
const mainScript = (page: Page) =>
  page
    .evaluate(() => document.querySelector('script[src^="main-"]')?.getAttribute('src') ?? '')
    .catch(() => '');
const stored = (page: Page, key: string) =>
  page.evaluate((k) => sessionStorage.getItem(k), key).catch(() => null);
const loads = async (page: Page) => Number(await stored(page, LOADS_KEY));
const workers = (page: Page) =>
  page
    .evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      return { installing: !!registration?.installing, waiting: !!registration?.waiting };
    })
    .catch(() => null);

async function openVersionA(page: Page): Promise<string> {
  await page.goto(`${origin}/`);
  await waitForServiceWorkerControl(page);
  await expect(homeCards(page).first()).toBeVisible();
  const script = await mainScript(page);
  expect(script).not.toBe('');
  return script;
}

/** The person comes back to the open app: the window is in view again. */
const comeBack = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

/**
 * The waiting worker answers this window. It answers in order, so whatever the app asked it before was answered too, and the
 * clock may move again without ending that question early.
 */
const waitingWorkerAnswers = (page: Page) =>
  page
    .evaluate(async () => {
      const waiting = (await navigator.serviceWorker.getRegistration())?.waiting;
      if (!waiting) return false;
      const { port1, port2 } = new MessageChannel();
      const answer = new Promise<boolean>((done) => (port1.onmessage = () => done(true)));
      waiting.postMessage({ type: 'SERVES_SHELL', scripts: [] }, [port2]);
      return answer;
    })
    .catch(() => false);

interface BusyCounter {
  __busyAnswers?: number;
}

/** Listens to the channel the windows use to ask each other whether an update may enter (`tab-busy.ts`). */
const countBusyAnswers = (page: Page) =>
  page.evaluate(() => {
    const counter = window as unknown as BusyCounter;
    counter.__busyAnswers = 0;
    new BroadcastChannel('uniover.tab-busy').addEventListener('message', (event) => {
      if ((event.data as { type?: string }).type === 'busy')
        counter.__busyAnswers = (counter.__busyAnswers ?? 0) + 1;
    });
  });
const busyAnswers = (page: Page) =>
  page.evaluate(() => (window as unknown as BusyCounter).__busyAnswers ?? 0);

/** Several automatic attempts go by, one at a time. */
async function letAttemptsPass(context: BrowserContext, times: number): Promise<void> {
  for (let i = 0; i < times; i++) await context.clock.fastForward(RETRY_MS);
}

async function expectNewVersion(page: Page, before: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const script = await mainScript(page);
        return script !== '' && script !== before;
      },
      { message: 'the new version is on the screen', timeout: SWITCH_TIMEOUT_MS },
    )
    .toBe(true);
}

/** The new worker is in control and nothing else waits: any reload it would ask for has been decided. */
async function expectSettled(page: Page): Promise<void> {
  await expect
    .poll(() => workers(page), { timeout: SWITCH_TIMEOUT_MS })
    .toEqual({ installing: false, waiting: false });
  await waitForServiceWorkerControl(page);
}

test.describe('an update that fails', () => {
  for (const broken of ['missing', 'cut'] as const) {
    test(`a new version with a code file ${broken} keeps the open one, offline too, and enters once it is whole`, async ({
      page,
      context,
    }) => {
      const before = await openVersionA(page);
      const { brokenHits: start } = await deploy({ version: 'b', broken });

      // Two checks, two failed installs: no loop in between.
      let hits = start;
      for (let check = 0; check < 2; check++) {
        await context.clock.fastForward(NEXT_CHECK_MS);
        await expect
          .poll(async () => (await deploy({})).brokenHits, { timeout: SWITCH_TIMEOUT_MS })
          .toBeGreaterThan(hits);
        await expect
          .poll(() => workers(page), { timeout: SWITCH_TIMEOUT_MS })
          .toEqual({ installing: false, waiting: false });
        hits = (await deploy({})).brokenHits;
      }
      await letAttemptsPass(context, 4);
      expect((await deploy({})).brokenHits, 'no install between the checks').toBe(hits);
      expect(await loads(page)).toBe(1);
      expect(await mainScript(page)).toBe(before);
      await expect(homeCards(page).first()).toBeVisible();

      // The failed install did not touch the files the old version opens with.
      await context.setOffline(true);
      await page.reload();
      await expect(homeCards(page).first()).toBeVisible();
      expect(await mainScript(page)).toBe(before);

      await deploy({ broken: 'none' });
      await context.setOffline(false);
      await expectNewVersion(page, before);
      await expect(homeCards(page).first()).toBeVisible();
      await expectSettled(page);
      expect(await loads(page), 'the offline reload of the test plus one').toBe(3);
      expect(await stored(page, NOTICE_KEY)).toBeNull();
    });
  }

  test('a new worker that never takes over does not hold the only window on the old version', async ({
    page,
    context,
  }) => {
    const before = await openVersionA(page);
    await deploy({ version: 'b', deaf: '1' });
    await context.clock.fastForward(NEXT_CHECK_MS);

    await expectNewVersion(page, before);
    await expect(homeCards(page).first()).toBeVisible();
    await expectSettled(page);
    await letAttemptsPass(context, 4);
    expect(await loads(page)).toBe(2);
    expect(await stored(page, NOTICE_KEY)).toBeNull();
  });

  test('a new worker that never takes over leaves two windows working on the old version', async ({
    page,
    context,
  }) => {
    const before = await openVersionA(page);
    const other = await context.newPage();
    await other.goto(`${origin}/tv/`);
    await waitForServiceWorkerControl(other);
    const windows = [page, other];
    await deploy({ version: 'b', deaf: '1' });
    await context.clock.fastForward(NEXT_CHECK_MS);

    for (const each of windows)
      await expect
        .poll(() => stored(each, AUTO_APPLY_KEY), {
          message: 'the window asked the new worker to take over',
          timeout: SWITCH_TIMEOUT_MS,
        })
        .not.toBeNull();
    await context.clock.fastForward(ACTIVATE_WAIT_MS);
    await letAttemptsPass(context, 4);
    for (const each of windows) {
      expect(await mainScript(each)).toBe(before);
      expect(await loads(each)).toBe(1);
      expect(await stored(each, NOTICE_KEY)).toBeNull();
    }
    await expect(homeCards(page).first()).toBeVisible();
    await expect.poll(() => workers(page)).toEqual({ installing: false, waiting: true });
  });

  // Chromium may keep the healthy worker waiting while the two windows stay open: opening the app again always updates.
  test('two windows held by a worker that never takes over open on the next deploy when the app is reopened', async ({
    page,
    context,
    browserName,
  }) => {
    const before = await openVersionA(page);
    const other = await context.newPage();
    await other.goto(`${origin}/tv/`);
    await waitForServiceWorkerControl(other);
    const windows = [page, other];
    await deploy({ version: 'b', deaf: '1' });
    await context.clock.fastForward(NEXT_CHECK_MS);
    for (const each of windows)
      await expect
        .poll(() => stored(each, AUTO_APPLY_KEY), { timeout: SWITCH_TIMEOUT_MS })
        .not.toBeNull();
    const firstTries = await Promise.all(windows.map((each) => stored(each, AUTO_APPLY_KEY)));
    await context.clock.fastForward(ACTIVATE_WAIT_MS);
    await waitingWorkerAnswers(page);

    const stuck = await page.evaluateHandle(
      async () => (await navigator.serviceWorker.getRegistration())?.waiting,
    );
    await deploy({ deaf: '0' });
    await context.clock.fastForward(NEXT_CHECK_MS);
    await expect
      .poll(
        () =>
          page.evaluate(async (old) => {
            const waiting = (await navigator.serviceWorker.getRegistration())?.waiting;
            return !!waiting && waiting !== old;
          }, stuck),
        { message: 'the healthy worker is waiting', timeout: SWITCH_TIMEOUT_MS },
      )
      .toBe(true);
    await context.clock.fastForward(GUARD_MS);
    for (const [i, each] of windows.entries())
      await expect
        .poll(
          async () => {
            const at = await stored(each, AUTO_APPLY_KEY);
            return (at !== null && at !== firstTries[i]) || (await loads(each)) === 2;
          },
          { message: 'the window asked the healthy worker, or was updated by it', timeout: 15_000 },
        )
        .toBe(true);

    const reopened = await context.newPage();
    for (const each of windows) await each.close();
    if (browserName === 'chromium') {
      // A closed app leaves no worker running. The test driver stays attached to them and would keep the old one alive.
      const session = await context.newCDPSession(reopened);
      await session.send('ServiceWorker.enable');
      await session.send('ServiceWorker.stopAllWorkers');
      await session.detach();
    }
    await reopened.goto(`${origin}/`);
    const opened = await mainScript(reopened);
    expect(opened).not.toBe('');
    expect(opened, 'the first page is already of the new version').not.toBe(before);
    await expect(homeCards(reopened).first()).toBeVisible();
    await expectSettled(reopened);
    expect(await loads(reopened)).toBe(1);
    expect(await stored(reopened, NOTICE_KEY)).toBeNull();
  });
});

test.describe('an update that arrives in use', () => {
  test('waits in every window while one controls the PC, and enters when the person leaves the PC', async ({
    page,
    context,
  }) => {
    await deploy({ owner: '1' });
    await installFakeRtc(page);
    const before = await openVersionA(page);
    await page.goto(`${origin}/pc/tela`);
    await injectRtcScreenMonitors(page, [{ id: 1, primary: true, width: 1920, height: 1080 }]);
    await injectRtcScreenFrame(page);
    const picture = page.locator('canvas[aria-label="Tela do PC"]');
    await expect(picture).toBeVisible();
    const other = await context.newPage();
    await other.goto(`${origin}/`);
    await expect(homeCards(other).first()).toBeVisible();
    await page.bringToFront();
    await countBusyAnswers(other);
    const opened = [await loads(page), await loads(other)];

    await deploy({ version: 'b' });
    await page.evaluate(async () => {
      await (await navigator.serviceWorker.getRegistration())?.update();
    });
    await expect
      .poll(() => workers(page), { timeout: SWITCH_TIMEOUT_MS })
      .toEqual({ installing: false, waiting: true });
    await comeBack(page);
    // The free window tries on its own; each time, the one in control answers that it is busy.
    for (let attempt = 0; attempt < 4; attempt++) {
      const answered = await busyAnswers(other);
      await context.clock.fastForward(RETRY_MS);
      await expect.poll(() => busyAnswers(other), { timeout: 15_000 }).toBeGreaterThan(answered);
    }
    expect([await loads(page), await loads(other)]).toEqual(opened);
    for (const each of [page, other]) expect(await mainScript(each)).toBe(before);
    expect(await workers(page)).toEqual({ installing: false, waiting: true });
    await expect(picture).toBeVisible();

    await page.evaluate(() => {
      history.pushState({}, '', '/');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    for (const each of [page, other]) await expectNewVersion(each, before);
    await expect(homeCards(page).first()).toBeVisible();
    await expectSettled(page);
    expect([await loads(page), await loads(other)]).toEqual(opened.map((count) => count + 1));
    for (const each of [page, other]) expect(await stored(each, NOTICE_KEY)).toBeNull();
  });
});

test.describe('at most one reload per opening', () => {
  test('coming back after a deploy reloads once, and another deploy right after waits for the guard', async ({
    page,
    context,
  }) => {
    const before = await openVersionA(page);
    await deploy({ version: 'b' });
    await comeBack(page);
    await expectNewVersion(page, before);
    await expect(homeCards(page).first()).toBeVisible();
    await expectSettled(page);
    const second = await mainScript(page);
    expect(await loads(page)).toBe(2);

    await deploy({ version: 'a' });
    await comeBack(page);
    await context.clock.fastForward(NEXT_CHECK_MS);
    await expect
      .poll(() => workers(page), { timeout: SWITCH_TIMEOUT_MS })
      .toEqual({ installing: false, waiting: true });
    await letAttemptsPass(context, 4);
    expect(await loads(page)).toBe(2);
    expect(await mainScript(page)).toBe(second);

    await context.clock.fastForward(GUARD_MS);
    await expectNewVersion(page, second);
    await expectSettled(page);
    expect(await loads(page)).toBe(3);
    expect(await stored(page, NOTICE_KEY)).toBeNull();
  });

  test('coming back after a deploy whose worker never takes over still reloads only once', async ({
    page,
    context,
  }) => {
    const before = await openVersionA(page);
    // The app looks for a new worker at most once a minute. With that look spent, the next return only compares the page, so
    // the reload does not cut an installation in half: WebKit may leave such a worker installing for a long time.
    await comeBack(page);
    await page.evaluate(async () => {
      await (await navigator.serviceWorker.getRegistration())?.update();
    });
    await deploy({ version: 'b', deaf: '1' });
    await comeBack(page);
    await expectNewVersion(page, before);
    await expect
      .poll(
        async () => ({
          loads: await loads(page),
          asked: (await stored(page, AUTO_APPLY_KEY)) !== null,
        }),
        {
          message: 'the reloaded window asked the new worker to take over',
          timeout: SWITCH_TIMEOUT_MS,
        },
      )
      .toEqual({ loads: 2, asked: true });
    const firstTry = await stored(page, AUTO_APPLY_KEY);
    const second = await mainScript(page);

    await context.clock.fastForward(ACTIVATE_WAIT_MS);
    await waitingWorkerAnswers(page);
    await context.clock.fastForward(GUARD_MS);
    // A window tries again only after the first try ended: by then a second reload would have been decided.
    await expect
      .poll(
        async () => ({
          loads: await loads(page),
          triedAgain: (await stored(page, AUTO_APPLY_KEY)) !== firstTry,
        }),
        { message: 'the first try ended without another reload', timeout: 15_000 },
      )
      .toEqual({ loads: 2, triedAgain: true });
    expect(await mainScript(page)).toBe(second);
    await expect(homeCards(page).first()).toBeVisible();
    expect(await workers(page)).toEqual({ installing: false, waiting: true });
    expect(await stored(page, NOTICE_KEY)).toBeNull();
  });
});
