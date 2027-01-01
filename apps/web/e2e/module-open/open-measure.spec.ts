import { Page } from '@playwright/test';
import { appendFileSync } from 'node:fs';
import { expect, test, waitForServiceWorkerControl } from '../fixtures';
import {
  HOME_CONTENT,
  MODULES,
  ModuleName,
  OpenSample,
  delayApi,
  fingerTap,
  median,
  mockModules,
  preparePage,
  sampleOpening,
  serveBuild,
  showCard,
} from './open-measure';

// The table of the opening times of each module. It measures, it does not check, so it only runs when asked:
//   MODULE_OPEN_RUNS=5 npx playwright test e2e/module-open/open-measure.spec.ts --project=s23-fe --workers=2
// MODULE_OPEN_DIST points to another build (the one from before a change); by default, dist/web/browser.
const RUNS = Number(process.env['MODULE_OPEN_RUNS'] ?? 0);
const OUTPUT = process.env['MODULE_OPEN_OUTPUT'];
const CPU_SLOWDOWN = 4;
const HOLD_MS = 80;
/** The time a person takes to choose a module once the first screen is there. */
const THINK_MS = 2_000;
const API_MS = 150;
/** The "Slow 4G" of the browser tools. */
const SLOW_4G = { latency: 562.5, downloadThroughput: 180_000, uploadThroughput: 84_375 };

test.skip(RUNS === 0, 'measures only when MODULE_OPEN_RUNS says how many runs');
test.use({ viewport: { width: 411, height: 800 } });
test.setTimeout(600_000);

async function slowDown(page: Page, slowNetwork: boolean): Promise<void> {
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setCPUThrottlingRate', { rate: CPU_SLOWDOWN });
  if (!slowNetwork) return;
  await client.send('Network.enable');
  await client.send('Network.emulateNetworkConditions', { offline: false, ...SLOW_4G });
}

function report(caseName: string, target: string, samples: readonly OpenSample[]): void {
  const of = (key: Exclude<keyof OpenSample, 'names'>) =>
    Math.round(median(samples.map((sample) => sample[key])));
  const line = [
    caseName,
    target,
    of('content'),
    of('lastRequest'),
    of('chunks'),
    of('chunkKb'),
    of('chunkChain'),
    of('longTasks'),
    of('calls'),
    of('callChain'),
    ...(target === 'home' ? [of('pageWait'), of('sessionWait')] : ['', '']),
  ].join(' | ');
  console.log(`| ${line} |`);
  if (OUTPUT) {
    appendFileSync(OUTPUT, `| ${line} |\n`);
    appendFileSync(`${OUTPUT}.raw`, `${JSON.stringify({ caseName, target, samples })}\n`);
  }
}

const TARGETS = ['home', ...Object.keys(MODULES)] as ('home' | ModuleName)[];

for (const target of TARGETS) {
  test(`service worker ready: ${target}`, async ({ context, page: setup }) => {
    const { url, server } = await serveBuild(API_MS);
    await mockModules(context);
    await delayApi(context, API_MS);
    await preparePage(setup);
    await setup.goto(url);
    await waitForServiceWorkerControl(setup);
    await expect(setup.locator(HOME_CONTENT).first()).toBeVisible({ timeout: 30_000 });
    if (target !== 'home') {
      // The person has been in the module before: what it keeps on the device is there.
      await showCard(setup, target);
      await setup.locator(MODULES[target].card).click();
      await sampleOpening(setup, MODULES[target].content, 'navigation');
    }
    await setup.close();
    const samples: OpenSample[] = [];
    for (let run = 0; run < RUNS; run++) {
      const page = await context.newPage();
      await preparePage(page);
      await slowDown(page, false);
      await page.goto(url, { waitUntil: 'commit' });
      if (target === 'home') samples.push(await sampleOpening(page, HOME_CONTENT, 'navigation'));
      else {
        await page.locator(MODULES[target].card).waitFor({ timeout: 60_000 });
        await showCard(page, target);
        await page.waitForTimeout(THINK_MS);
        await fingerTap(page, MODULES[target].card, HOLD_MS);
        samples.push(await sampleOpening(page, MODULES[target].content, 'touch'));
      }
      await page.close();
    }
    report('service worker ready', target, samples);
    server.close();
  });

  test(`first visit, slow 4G: ${target}`, async ({ browser }) => {
    const { url, server } = await serveBuild(0);
    const samples: OpenSample[] = [];
    for (let run = 0; run < RUNS; run++) {
      const context = await browser.newContext({
        serviceWorkers: 'block',
        hasTouch: true,
        isMobile: true,
        viewport: { width: 411, height: 800 },
      });
      await mockModules(context);
      await delayApi(context, SLOW_4G.latency);
      await context.addInitScript(() => {
        const read = Storage.prototype.getItem;
        Storage.prototype.getItem = function (key: string) {
          if (/^uniover\.(tour|install-hint)\./.test(String(key)))
            return JSON.stringify({ never: true, startedAt: '2026-01-01', doneAt: '2026-01-01' });
          return read.call(this, key);
        };
      });
      const page = await context.newPage();
      await preparePage(page);
      await slowDown(page, true);
      await page.goto(url, { waitUntil: 'commit' });
      if (target === 'home') samples.push(await sampleOpening(page, HOME_CONTENT, 'navigation'));
      else {
        await page.locator(MODULES[target].card).waitFor({ timeout: 60_000 });
        await showCard(page, target);
        await page.waitForTimeout(THINK_MS);
        await fingerTap(page, MODULES[target].card, HOLD_MS);
        samples.push(await sampleOpening(page, MODULES[target].content, 'touch'));
      }
      await context.close();
    }
    report('first visit, slow 4G', target, samples);
    server.close();
  });
}
