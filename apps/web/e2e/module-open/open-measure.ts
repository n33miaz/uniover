import { gzipSync } from 'node:zlib';
import { createServer, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { BrowserContext, Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { mockPcApi } from '../pc/pc-mock';
import { createAppServer } from '../server/app-server.mjs';
import { mockShoppingApi } from '../shopping/shopping-mock';
import { seedTraining } from '../training/support/training-seed';
import { mockTrainingApi } from '../training/support/training-server';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { bringModule } from '../home/open-module';

/** What a person sees when a module is really open: its content, with no waiting shape left inside `main`. */
export const MODULES = {
  tv: { card: 'article[data-module="tv"] a', content: '.tv[data-screen-ready="tv"]' },
  pc: { card: 'article[data-module="pc"] a.card-link', content: 'app-pc-mouse-page' },
  training: { card: 'article[data-module="training"] a', content: 'app-today-home' },
  shopping: { card: 'article[data-module="shopping"] a', content: 'app-shopping-hub-page .paths' },
  videos: {
    card: 'article[data-module="videos"] a',
    content: 'app-video-inbox-page .inbox-container',
  },
  settings: { card: 'a.hero-settings', content: '.settings[data-screen-ready="settings"]' },
} as const;
export type ModuleName = keyof typeof MODULES;

/** Brings the card of a module to the front of the home, as the person does before opening it. */
export async function showCard(page: Page, name: ModuleName): Promise<void> {
  if (name !== 'settings') await bringModule(page, name);
}

export const HOME_CONTENT = '.home article.card a';

/** Every API the modules of this account talk to, answered by the fake server of the end-to-end tests. */
export async function mockModules(context: BrowserContext): Promise<void> {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  await mockTvApi(context, identity);
  await mockPcApi(context, identity);
  await mockShoppingApi(context, identity);
  seedTraining(await mockTrainingApi(context));
}

/** The answer of the API and of the page takes this long (the requests the mocks answer never reach the network). */
export async function delayApi(context: BrowserContext, ms: () => number): Promise<void> {
  await context.route('**/api/**', async (route) => {
    await new Promise((done) => setTimeout(done, ms()));
    // The page may be gone by now.
    await route.fallback().catch(() => undefined);
  });
}

export async function preparePage(page: Page): Promise<void> {
  await installFakeEventSource(page);
  await page.addInitScript(() => {
    const w = window as unknown as {
      __longTasks: { start: number; ms: number }[];
      __shimmer: { start: number; end: number }[];
      __down: number;
    };
    w.__longTasks = [];
    w.__shimmer = [];
    const shapes = document.getElementsByClassName('ui-skeleton');
    let since: number | null = null;
    const watch = () => {
      const now = performance.now();
      const shines = [...shapes].some(
        (shape) =>
          !shape.closest('.leaving') &&
          shape.getClientRects().length > 0 &&
          getComputedStyle(shape).visibility !== 'hidden',
      );
      if (shines && since === null) w.__shimmer.push({ start: (since = now), end: now });
      else if (since !== null) w.__shimmer[w.__shimmer.length - 1].end = now;
      if (!shines) since = null;
      requestAnimationFrame(watch);
    };
    requestAnimationFrame(watch);
    performance.setResourceTimingBufferSize(2000);
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        w.__longTasks.push({ start: entry.startTime, ms: entry.duration });
    }).observe({ type: 'longtask', buffered: true });
    window.addEventListener('pointerdown', () => (w.__down = performance.now()), {
      capture: true,
      passive: true,
    });
  });
}

/** The build served as the API serves it, compressed, with `pageDelayMs()` before each page. */
export async function serveBuild(
  pageDelayMs: () => number,
): Promise<{ url: string; server: Server }> {
  const root = process.env['MODULE_OPEN_DIST'] ?? join(process.cwd(), 'dist/web/browser');
  const inner = createAppServer({
    resolveRoot: () => root,
    beforePage: () => new Promise<void>((done) => setTimeout(done, pageDelayMs())),
  });
  const zipped = new Map<string, Buffer>();
  const server = createServer((req, res) => {
    const end = res.end.bind(res) as (body?: unknown) => ServerResponse;
    const head = res.writeHead.bind(res) as (status: number, headers?: object) => ServerResponse;
    let status = 200;
    let headers: Record<string, string> = {};
    res.writeHead = ((code: number, extra: Record<string, string> = {}) => {
      status = code;
      headers = extra;
      return res;
    }) as typeof res.writeHead;
    res.end = ((body?: Buffer | string) => {
      let out: Buffer | string | undefined = body;
      if (body && /javascript|css|html|json|svg/.test(headers['content-type'] ?? '')) {
        const key = req.url ?? '';
        const page = headers['content-type']?.includes('html');
        out = (!page && zipped.get(key)) || gzipSync(body);
        if (!page) zipped.set(key, out as Buffer);
        headers = { ...headers, 'content-encoding': 'gzip' };
      }
      head(status, headers);
      return end(out);
    }) as typeof res.end;
    inner.emit('request', req, res);
  });
  await new Promise<void>((done) => server.listen(0, done));
  return { url: `http://localhost:${(server.address() as AddressInfo).port}`, server };
}

export interface OpenSample {
  /** From the start (finger down, or the navigation) to the content on the screen, in milliseconds. */
  readonly content: number;
  /** How long a waiting shape was on the screen, until the network was quiet. */
  readonly shimmer: number;
  readonly lastRequest: number;
  readonly chunks: number;
  readonly chunkKb: number;
  /** The longest run of chunks in which each one starts only after another ended. */
  readonly chunkChain: number;
  readonly longTasks: number;
  readonly calls: number;
  readonly callChain: number;
  /** How long the navigation waited for the page, and until when the session was being confirmed (only for a navigation). */
  readonly pageWait: number;
  readonly sessionWait: number;
  readonly names: readonly string[];
}

/** Waits for the content of `selector` and then for the network to be quiet, and reads what the opening cost. */
export async function sampleOpening(
  page: Page,
  selector: string,
  from: 'touch' | 'navigation',
): Promise<OpenSample> {
  const content = await page.evaluate(
    (target) =>
      new Promise<number>((resolve) => {
        const look = () => {
          const shown = document.querySelector(target)?.getClientRects().length;
          const waiting = document.querySelector(
            'main .ui-skeleton, #boot-skeleton:not(.leaving), app-update-skeleton .bs-root:not(.leaving)',
          );
          if (shown && !waiting) resolve(performance.now());
          else requestAnimationFrame(look);
        };
        look();
      }),
    selector,
  );
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        let count = -1;
        const look = () => {
          const now = performance.getEntriesByType('resource').length;
          if (now === count) return resolve();
          count = now;
          setTimeout(look, 1_200);
        };
        look();
      }),
  );
  return page.evaluate(
    ({ shownAt, touch }) => {
      const w = window as unknown as {
        __longTasks: { start: number; ms: number }[];
        __shimmer: { start: number; end: number }[];
        __down: number;
      };
      const start = touch ? w.__down : 0;
      const all = (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).filter(
        (entry) => entry.startTime >= start,
      );
      const chain = (list: PerformanceResourceTiming[]) => {
        const depth = new Map<PerformanceResourceTiming, number>();
        for (const entry of [...list].sort((a, b) => a.startTime - b.startTime)) {
          const before = [...depth].filter(([other]) => other.responseEnd <= entry.startTime);
          depth.set(entry, 1 + Math.max(0, ...before.map(([, value]) => value)));
        }
        return Math.max(0, ...depth.values());
      };
      const js = all.filter((entry) => /\/(chunk|main|polyfills)-[^/]+\.js$/.test(entry.name));
      const api = all.filter((entry) => entry.name.includes('/api/'));
      const beforeContent = (entry: PerformanceResourceTiming) => entry.startTime <= shownAt;
      return {
        content: shownAt - start,
        shimmer: w.__shimmer.reduce(
          (sum, { start: from, end }) => sum + Math.max(0, end - Math.max(from, start)),
          0,
        ),
        lastRequest: Math.max(0, ...all.map((entry) => entry.responseEnd - start)),
        chunks: js.filter(beforeContent).length,
        chunkKb: js.filter(beforeContent).reduce((sum, e) => sum + e.decodedBodySize, 0) / 1000,
        chunkChain: chain(js.filter(beforeContent)),
        longTasks: w.__longTasks
          .filter((task) => task.start >= start && task.start <= shownAt)
          .reduce((sum, task) => sum + task.ms, 0),
        calls: api.length,
        callChain: chain(api),
        pageWait: (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming)
          .responseStart,
        sessionWait: Math.max(
          0,
          ...api.filter((e) => /\/(refresh|me)$/.test(e.name)).map((e) => e.responseEnd),
        ),
        names: all.map(
          (e) =>
            `${Math.round(e.startTime - start)}-${Math.round(e.responseEnd - start)} ${new URL(e.name).pathname}`,
        ),
      };
    },
    { shownAt: content, touch: from === 'touch' },
  );
}

/** A tap as a finger does it: down, a short hold and up. */
export async function fingerTap(page: Page, selector: string, holdMs: number): Promise<void> {
  const box = await page.locator(selector).boundingBox();
  if (!box) throw new Error(`nothing to tap: ${selector}`);
  const client = await page.context().newCDPSession(page);
  const touchPoints = [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }];
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints });
  await new Promise((done) => setTimeout(done, holdMs));
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
}
