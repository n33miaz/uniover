import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { after, before, beforeEach, afterEach, test } from 'node:test';
import { chromium } from 'playwright';
import { FIXED_NOW, nativeStandIns, prepareSignedIn } from '../lib/signed-in.mjs';

/** A site with a page, and a live API that must never be asked. */
let server;
let origin;
let browser;
let context;
let page;
const live = [];

before(async () => {
  server = createServer((request, response) => {
    if (request.url.startsWith('/api/')) live.push(`${request.method} ${request.url}`);
    if (request.url === '/health/version') {
      response.setHeader('content-type', 'application/json');
      return response.end('{"commit":"live"}');
    }
    if (request.url === '/sw.js') {
      response.setHeader('content-type', 'text/javascript');
      // The worst case: a service worker that asks the API by itself.
      return response.end(`
        self.addEventListener('activate', (event) => event.waitUntil(clients.claim()));
        self.addEventListener('fetch', (event) => event.respondWith(fetch(event.request)));
      `);
    }
    response.setHeader('content-type', 'text/html');
    response.end('<!doctype html><title>site</title><h1>site</h1>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  server.close();
});
beforeEach(async () => {
  live.length = 0;
  context = await browser.newContext();
  page = await context.newPage();
  await page.goto(origin);
});
afterEach(() => context.close());

const call = (path, options) =>
  page.evaluate(
    async ([address, init]) => {
      try {
        const response = await fetch(address, init);
        return { status: response.status, body: await response.text() };
      } catch {
        return { status: 0 };
      }
    },
    [path, options],
  );

test('a call with a sample answer is served and nothing reaches the live API', async () => {
  const samples = await prepareSignedIn(page);
  await page.goto(origin);
  const headers = { 'x-uniover-client': 'web', 'content-type': 'application/json' };
  const refresh = await call('/api/v1/identity/auth/refresh', { method: 'POST', headers });
  assert.equal(refresh.status, 200);
  assert.ok(JSON.parse(refresh.body).accessToken);
  await samples.assertAnswered(page);
  assert.deepEqual(live, []);
});

test('a call without a sample answer fails the run by name', async () => {
  const samples = await prepareSignedIn(page);
  await page.goto(origin);
  assert.equal((await call('/api/v1/new-module/things?page=1')).status, 0);
  await assert.rejects(samples.assertAnswered(page), /GET \/api\/v1\/new-module\/things/);
  assert.deepEqual(live, []);
});

test('there is a sample for each module of the API that the site calls', async () => {
  const web = new URL('../../../web/src/app/', import.meta.url);
  const sources = globSync('**/*.ts', { cwd: web }).filter((path) => !path.endsWith('.spec.ts'));
  const paths = sources.flatMap((path) =>
    [...readFileSync(new URL(path, web), 'utf8').matchAll(/apiBase\}(\/v1\/[\w-]+)([\w/-]*)/g)].map(
      ([, module, rest]) => `/api${module}${rest || '/any'}`,
    ),
  );
  assert.ok(paths.length >= 5);
  const samples = await prepareSignedIn(page);
  await page.goto(origin);
  for (const path of new Set(paths)) await call(path);
  // The paths are not whole, so a known module may refuse them: only a call that no sample takes counts.
  const problems = await samples.assertAnswered(page).catch((error) => error.message);
  assert.deepEqual(problems?.match(/no sample answer: .+/g) ?? [], []);
  assert.deepEqual(live, []);
});

test('an error answer inside a known module also fails by name', async () => {
  const samples = await prepareSignedIn(page);
  await page.goto(origin);
  await call('/api/v1/identity/new-thing');
  await assert.rejects(samples.assertAnswered(page), /GET \/api\/v1\/identity\/new-thing -> \d+/);
  assert.deepEqual(live, []);
});

test('a write outside the API is refused by name', async () => {
  const samples = await prepareSignedIn(page);
  await page.goto(origin);
  await call('/anything', { method: 'POST' });
  await assert.rejects(samples.assertAnswered(page), /POST \/anything/);
});

test('the version of the site is the live one', async () => {
  await prepareSignedIn(page);
  await page.goto(origin);
  assert.deepEqual(JSON.parse((await call('/health/version')).body), { commit: 'live' });
});

test('a service worker that was already installed does not answer, and none is installed', async () => {
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  assert.ok(await page.evaluate(() => navigator.serviceWorker.controller !== null));
  await prepareSignedIn(page);
  await page.goto(origin);
  const state = await page.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js');
    return {
      controlled: navigator.serviceWorker.controller !== null,
      installed: (await navigator.serviceWorker.getRegistrations()).length,
    };
  });
  assert.deepEqual(state, { controlled: false, installed: 0 });
});

test('every load starts at the same instant, and time still passes', async () => {
  await prepareSignedIn(page);
  await page.goto(origin);
  const [first, second, parsed] = await page.evaluate(async () => {
    const start = Date.now();
    await new Promise((resolve) => setTimeout(resolve, 50));
    return [start, new Date().getTime(), new Date('2026-01-02T00:00:00Z').toISOString()];
  });
  assert.ok(first >= FIXED_NOW && first < FIXED_NOW + 30_000);
  assert.ok(second > first);
  assert.equal(parsed, '2026-01-02T00:00:00.000Z');
});

// What the bridge of the app does in the page, before or after the stand-ins.
const bridge = () => {
  'use strict';
  const root = (window.Capacitor = window.Capacitor || {});
  const plugins = (root.Plugins = root.Plugins || {});
  plugins.UniOverTv = { info: async () => ({ version: 99, families: [] }) };
  root.PluginHeaders = [];
};
const versionOfTv = () => window.Capacitor.Plugins.UniOverTv.info().then((info) => info.version);

for (const order of ['before', 'after']) {
  test(`the stand-ins win over a native bridge that starts ${order} them`, async () => {
    if (order === 'before') await context.addInitScript(bridge);
    await prepareSignedIn(page);
    if (order === 'after') await context.addInitScript(bridge);
    await page.goto(origin);
    assert.equal(await page.evaluate(versionOfTv), 2);
  });
}

test('the stand-in of the app is not taken for an old app, which the site covers', async () => {
  const source = readFileSync(
    new URL('../../../web/src/app/core/pwa/outdated-install.ts', import.meta.url),
    'utf8',
  );
  const lastOld = Number(/LAST_OLD_NAME_BUILD = ([\d_]+)/.exec(source)?.[1].replaceAll('_', ''));
  assert.ok(lastOld > 0);
  await page.evaluate(nativeStandIns);
  const { build } = await page.evaluate(() => window.Capacitor.Plugins.UniOverTv.info());
  assert.ok(build > lastOld, `build ${build} is not newer than ${lastOld}`);
});

test('there is a stand-in for each plugin that the site reads', async () => {
  const source = readFileSync(
    new URL('../../../web/src/app/core/native/native-plugins.ts', import.meta.url),
    'utf8',
  );
  const names = [...source.matchAll(/readonly (UniOver\w+)\?:/g)].map(([, name]) => name);
  await page.evaluate(nativeStandIns);
  const standIns = await page.evaluate(() => Object.keys(window.Capacitor.Plugins));
  assert.ok(names.length >= 5);
  // A stand-in may come before the plugin that the site will read.
  const missing = names.filter((name) => !standIns.includes(name));
  assert.deepEqual(missing, [], `plugins without a stand-in: ${missing.join(', ')}`);
});

test('the stand-ins of the phone and of its timers refuse actions and have no timer', async () => {
  await page.evaluate(nativeStandIns);
  const answers = await page.evaluate(async () => {
    const { UniOverPhone: phone, UniOverSchedule: schedule } = window.Capacitor.Plugins;
    const codeOf = (call) =>
      call.then(
        () => 'done',
        (error) => error.code,
      );
    return {
      share: await codeOf(phone.share({ files: [] })),
      readText: await codeOf(phone.readText()),
      keepScreenOn: await codeOf(phone.keepScreenOn({ enabled: true })),
      timers: await schedule.get({ id: 'tv' }),
      set: await codeOf(schedule.set({ id: 'tv', dueAt: 0 })),
      cancel: await codeOf(schedule.cancel({ id: 'tv' })),
    };
  });
  assert.deepEqual(answers, {
    share: 'failed',
    readText: 'failed',
    keepScreenOn: 'done',
    timers: {},
    set: 'failed',
    cancel: 'failed',
  });
});

test('the stand-in of the robot vacuum has one robot, with its state, and refuses actions', async () => {
  await prepareSignedIn(page);
  await page.goto(origin);
  const answers = await page.evaluate(async () => {
    const { UniOverVacuum: vacuum } = window.Capacitor.Plugins;
    const codeOf = (call) =>
      call.then(
        () => 'done',
        (error) => error.code,
      );
    const { units } = await vacuum.list();
    const { controls } = await vacuum.state({ id: units[0].id });
    return {
      robots: units.length,
      controls: controls.map(({ id }) => id),
      needsPermission: (await vacuum.info()).needsPermission,
      command: await codeOf(vacuum.command({ id: units[0].id, control: 'dock' })),
      discover: await codeOf(vacuum.discover()),
    };
  });
  assert.equal(answers.robots, 1);
  assert.ok(['cleaning', 'dock', 'state', 'battery'].every((id) => answers.controls.includes(id)));
  assert.equal(answers.needsPermission, false);
  assert.equal(answers.command, 'failed');
  assert.equal(answers.discover, 'failed');
});
