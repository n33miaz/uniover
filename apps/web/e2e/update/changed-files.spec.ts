import { createHash } from 'node:crypto';
import { cp, readFile, rename, writeFile } from 'node:fs/promises';
import { Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { Page } from '@playwright/test';
import { hashedName, stabilizeFolder } from '../../scripts/stable-imports.mjs';
import { expect, test, waitForServiceWorkerControl } from '../fixtures';
import { createAppServer } from '../server/app-server.mjs';

/**
 * An update downloads only the files that changed when the build imports by stable names (`scripts/stable-imports.mjs`).
 * Version `a` is the build with that step applied, whether the switch is on or not; version `b` is `a` with one code file
 * changed, as a deploy of a small change, and the mark that tells the open page about it. The fixture fails the test on any
 * violation of the content policy.
 */
const DIST = resolve(process.env['UPDATE_E2E_DIST'] ?? 'dist/web/browser');
const SWITCH_TIMEOUT_MS = 45_000;

let server: Server;
let origin = '';
let root = '';
let versionA = '';
let versionB = '';
let changedFile = '';
let markFile = '';
let served: string[] = [];

/** The module script that is neither of the two of the Angular build (`main` and `polyfills`). */
const markOf = (html: string) => /<script src="(chunk-[\w-]{8}\.js)" type="module"/.exec(html)![1];

/** The list of the worker follows the new names, and its pages get another revision, as build-sw.mjs would write them. */
async function renameInWorker(folder: string, renames: ReadonlyMap<string, string>): Promise<void> {
  const file = join(folder, 'sw.js');
  let text = await readFile(file, 'utf8');
  for (const [from, to] of renames) text = text.replaceAll(from, to);
  const page = await readFile(join(folder, 'index.html'), 'utf8');
  // A build with the switch off has no mark in the list yet.
  const mark = markOf(page);
  if (!text.includes(mark))
    text = text.replace('{"revision":', `{"revision":"${mark}","url":"${mark}"},{"revision":`);
  const revision = createHash('sha256').update(page).digest('hex').slice(0, 16);
  await writeFile(
    file,
    text.replace(
      /"revision":"[0-9a-f]{16}","url":"(\/[^"]*)"/g,
      `"revision":"${revision}","url":"$1"`,
    ),
  );
}

async function importMapOf(folder: string): Promise<string> {
  const html = await readFile(join(folder, 'index.html'), 'utf8');
  return /<script type="importmap">(.*?)<\/script>/.exec(html)![1];
}

test.describe.configure({ mode: 'default', timeout: 120_000 });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  // The output folder of the test run, which Playwright empties each time.
  const work = join(test.info().project.outputDir, `changed-files-${test.info().workerIndex}`);
  versionA = join(work, 'a');
  versionB = join(work, 'b');
  await cp(DIST, versionA, { recursive: true });
  const stats = join(DIST, '..', 'browser-stats.json');
  await renameInWorker(versionA, await stabilizeFolder(versionA, stats));

  await cp(versionA, versionB, { recursive: true });
  const [old] = Object.values(
    (JSON.parse(await importMapOf(versionB)) as { imports: Record<string, string> }).imports,
  )
    .map((target) => target.slice(2))
    .filter((name) => name.startsWith('chunk-'));
  const text = `${await readFile(join(versionB, old), 'utf8')}\n// changed`;
  changedFile = hashedName(old, text);
  await writeFile(join(versionB, old), text);
  await rename(join(versionB, old), join(versionB, changedFile));
  const page = join(versionB, 'index.html');
  const html = await readFile(page, 'utf8');
  const mark = markOf(html);
  markFile = hashedName(mark, changedFile);
  await rename(join(versionB, mark), join(versionB, markFile));
  const renames = new Map([
    [old, changedFile],
    [mark, markFile],
  ]);
  await writeFile(page, html.replaceAll(old, changedFile).replaceAll(mark, markFile));
  await renameInWorker(versionB, renames);

  server = createAppServer({
    resolveRoot: () => root,
    beforeAsset: async (_req: unknown, pathname: string) => void served.push(pathname.slice(1)),
  });
  await new Promise<void>((done) => server.listen(0, done));
  origin = `http://localhost:${(server.address() as AddressInfo).port}`;
});

test.afterAll(() => {
  server?.closeAllConnections();
  server?.close();
});

test.beforeEach(() => {
  root = versionA;
  served = [];
});

const homeCards = (page: Page) => page.locator('article.card');
const mapOf = (page: Page) =>
  page
    .evaluate(() => document.querySelector('script[type="importmap"]')?.textContent ?? '')
    .catch(() => '');

async function openVersionA(page: Page): Promise<void> {
  await page.goto(`${origin}/`);
  await waitForServiceWorkerControl(page);
  await expect(homeCards(page).first()).toBeVisible();
  expect(await mapOf(page)).toContain('"imports"');
}

test('an update of one file downloads that file and no other code, then opens without network', async ({
  page,
  context,
}) => {
  await openVersionA(page);
  let loads = 0;
  page.on('load', () => loads++);
  root = versionB;
  served = [];
  await page.evaluate(async () => {
    await (await navigator.serviceWorker.getRegistration())?.update();
  });

  await expect
    .poll(async () => (await mapOf(page)).includes(changedFile), {
      message: 'the new version opened',
      timeout: SWITCH_TIMEOUT_MS,
    })
    .toBe(true);
  await waitForServiceWorkerControl(page);
  await expect(homeCards(page).first()).toBeVisible();
  const code = served.filter((name) => /-[\w-]{8}\.(js|css)$/.test(name));
  expect([...new Set(code)].sort()).toEqual([changedFile, markFile].sort());

  expect(loads, 'the page reloaded once').toBe(1);

  await context.setOffline(true);
  await page.reload();
  await expect(homeCards(page).first()).toBeVisible();
  expect(await mapOf(page)).toContain(changedFile);
  // A route whose code was not on the screen yet: the map resolves it to a file the worker keeps.
  await page.goto(`${origin}/conectar`);
  await expect(page.getByRole('heading', { level: 1, name: 'Abra no Computador' })).toBeVisible();
});
