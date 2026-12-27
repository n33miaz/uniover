import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

/** The instant at which every page starts. The sample data is from the weeks before it. */
export const FIXED_NOW = Date.UTC(2026, 10, 1, 15, 0);

const here = (path) => fileURLToPath(new URL(path, import.meta.url));

/** Bundles the TypeScript samples of the web tests. They only need `expect`, which `playwright` also has. */
async function bundleSamples() {
  const folder = here('../node_modules/.cache/parity');
  mkdirSync(folder, { recursive: true });
  const outfile = `${folder}/samples-${process.pid}.mjs`;
  await build({
    entryPoints: [here('samples.ts')],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    alias: { '@playwright/test': 'playwright/test' },
    external: ['playwright'],
    logLevel: 'warning',
  });
  try {
    return await import(pathToFileURL(outfile).href);
  } finally {
    rmSync(outfile);
  }
}

let bundled;
/** Both sides start together and share one bundle. */
const loadSamples = () => (bundled ??= bundleSamples());

/** Runs inside the page. Every load starts at `now`, on both sides, and time passes from there. */
function startClockAt(now) {
  const RealDate = Date;
  const started = performance.now();
  const current = () => now + Math.floor(performance.now() - started);
  window.Date = new Proxy(RealDate, {
    apply: () => new RealDate(current()).toString(),
    construct: (target, values, self) =>
      Reflect.construct(target, values.length ? values : [current()], self),
    get: (target, key) => (key === 'now' ? current : Reflect.get(target, key)),
  });
}

/** Runs inside the page: no service worker is installed, as with `serviceWorkers: 'block'` of Playwright. */
function refuseServiceWorker() {
  if (navigator.serviceWorker) navigator.serviceWorker.register = async () => undefined;
}

/** Runs inside the page: the tours open by themselves on a first visit and would cover the screen. */
function markToursAsSeen() {
  const read = Storage.prototype.getItem;
  Storage.prototype.getItem = function (key) {
    const value = read.call(this, key);
    if (value !== null || !String(key).startsWith('uniover.tour.')) return value;
    return JSON.stringify({ startedAt: '2026-01-01', doneAt: '2026-01-01' });
  };
}

/**
 * Runs inside the page: the same answers on both sides for the native plugins, which only the app has. This phone has no
 * paired TV, so the TV of the account is controlled as on the site, and it can turn a PC on. `robots` are the robot
 * vacuums it has connected, all in the state that `controls` says.
 */
export function nativeStandIns({ robots, controls } = { robots: [], controls: [] }) {
  const refuse = () => Promise.reject(Object.assign(new Error('failed'), { code: 'failed' }));
  const listen = () => ({ remove: () => undefined });
  const Plugins = {
    UniOverTv: {
      info: async () => ({
        version: 2,
        // The highest Android `versionCode`: without a current build the site covers every screen to ask for an update.
        build: 2_100_000_000,
        needsPermission: false,
        families: [{ id: 'android', features: ['key', 'text', 'launch', 'powerOff', 'wake'] }],
      }),
      list: async () => ({ tvs: [] }),
      discover: async () => ({ tvs: [] }),
      addListener: listen,
      ...Object.fromEntries(
        ['pairStart', 'pairFinish', 'pairCancel', 'wake', 'key', 'text', 'launch', 'apps']
          .concat(['openSettings', 'powerOff', 'forget'])
          .map((method) => [method, refuse]),
      ),
    },
    UniOverWake: {
      info: async () => ({ version: 1, known: true, localNetwork: true, needsPermission: false }),
      remember: async () => ({}),
      wake: refuse,
    },
    UniOverVolume: { setEnabled: async () => ({}), addListener: listen },
    UniOverFiles: { save: refuse },
    UniOverPhone: { share: refuse, keepScreenOn: async () => ({}), readText: refuse },
    UniOverSchedule: { get: async () => ({}), set: refuse, cancel: refuse },
    UniOverRest: { set: refuse, cancel: refuse },
    UniOverVacuum: {
      info: async () => ({ version: 1, needsPermission: false }),
      list: async () => ({ units: robots }),
      state: async () => ({ controls }),
      ...Object.fromEntries(
        ['discover', 'connect', 'connectByProject', 'command', 'forget'].map((method) => [
          method,
          refuse,
        ]),
      ),
    },
  };
  // The bridge of the app may start before or after this script: what it writes here is accepted and has no effect.
  const sealed = (target) => new Proxy(target, { set: () => true, defineProperty: () => true });
  const standIn = sealed({ Plugins: sealed(Plugins) });
  try {
    Object.defineProperty(window, 'Capacitor', {
      configurable: false,
      get: () => standIn,
      set: () => undefined,
    });
  } catch {
    // Declared by the bridge with `var`, so it cannot be redefined, only written.
    window.Capacitor = standIn;
  }
}

const PRODUCTS = [
  ['Banana', 'hortifruti', 6, true, 4.99],
  ['Pão francês', 'padaria', 8, true, null],
  ['Arroz', 'mercearia', 2, true, 27.9],
  ['Leite', 'laticinios', 4, true, null],
  ['Detergente', 'limpeza', 1, false, null],
];

/** A list with something of each kind and a purchase under way, with part of it already in the cart. */
function seedShopping(shopping) {
  const id = (block, index) => `${block}0000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
  const purchaseId = id(7, 1);
  shopping.put('purchase', purchaseId, {
    status: 'open',
    fromList: true,
    startedAt: new Date(FIXED_NOW).toISOString(),
    budget: 80,
    deleted: false,
  });
  PRODUCTS.forEach(([name, section, quantity, needed, unitPrice], index) => {
    const productId = id(5, index);
    shopping.put('product', productId, { name, section, unit: null, deleted: false });
    shopping.put('listItem', id(6, index), { productId, quantity, needed, deleted: false });
    if (!needed) return;
    const picked = unitPrice !== null;
    const line = { purchaseId, productId, quantity, unitPrice, picked, deleted: false };
    shopping.put('purchaseItem', id(8, index), line);
  });
}

const addressOf = (request) => new URL(request.url()).pathname;
const isApi = (path) => path.startsWith('/api/');

/**
 * Signs `page` in with sample data: from the next load on, no call to the API leaves the browser. The page has to be on
 * the site already. Returns what the screens need from the samples, and the check that every call had an answer.
 */
export async function prepareSignedIn(page) {
  const context = page.context();
  const samples = await loadSamples();
  const problems = new Set();
  const intercepted = new Set();

  // A service worker can fetch by itself, out of reach of the interception below: this run does not have one.
  await page.evaluate(async () => {
    const registrations = (await navigator.serviceWorker?.getRegistrations()) ?? [];
    await Promise.all(registrations.map((registration) => registration.unregister()));
    await Promise.all((await caches.keys()).map((name) => caches.delete(name)));
  });
  await context.addInitScript(refuseServiceWorker);
  await context.addInitScript(startClockAt, FIXED_NOW);
  await context.addInitScript(markToursAsSeen);
  await context.addInitScript(nativeStandIns, {
    robots: [samples.ROOM],
    controls: samples.robotControls(),
  });
  await samples.installFakeEventSource(page);

  // The last route wins: what gets here has no sample. Only files of the site are read from the network.
  await context.route('**/*', (route) => {
    const request = route.request();
    const path = addressOf(request);
    if (!isApi(path) && ['GET', 'HEAD'].includes(request.method())) return route.continue();
    problems.add(`no sample answer: ${request.method()} ${path}`);
    return route.abort();
  });
  const identity = await samples.mockIdentityApi(context);
  identity.loggedIn = true;
  // The modules under /api/v1/tv/ share a prefix, so the general one comes first.
  const tv = await samples.mockTvApi(context, identity);
  const livre = await samples.mockLivreApi(context, identity);
  const siri = await samples.mockSiriApi(context, identity);
  const system = await samples.mockSystemApi(context, identity);
  const devices = await samples.mockDevicesApi(context, identity);
  const audit = await samples.mockAuditApi(context, identity);
  const pc = await samples.mockPcApi(context, identity);
  const shopping = await samples.mockShoppingApi(context, identity);
  const training = await samples.mockTrainingApi(context);
  await samples.mockClimateApi(context);
  // Reads that the web tests answer only inside one test.
  for (const [path, json] of Object.entries(JSON.parse(readFileSync(here('../samples.json'))))) {
    await context.route(
      (url) => url.pathname === path,
      (route) => (route.request().method() === 'GET' ? route.fulfill({ json }) : route.fallback()),
    );
  }
  // Read from the live site, so that both sides are still checked to be the same version.
  await context.route('**/health/version', (route) => route.continue());

  samples.seedSettings({ identity, tv, livre, siri, system, devices, audit, pc });
  samples.seedTraining(training);
  samples.seedProgress(training);
  seedShopping(shopping);

  context.on('request', (request) => intercepted.add(addressOf(request)));
  context.on('response', async (response) => {
    const path = addressOf(response.request());
    if (!isApi(path)) return;
    const call = `${response.request().method()} ${path}`;
    if (response.status() >= 400) problems.add(`error answer: ${call} -> ${response.status()}`);
    // An answer that was fulfilled here has no server.
    if (await response.serverAddr().catch(() => null)) problems.add(`left the samples: ${call}`);
  });

  return {
    /** What the API sends when the event stream of the remote opens. */
    async sendTvState(target, timeout) {
      await samples.waitForTvStream(target, tv, { timeout });
      await samples.emitSse(target, 'tv.state', tv.state);
      await samples.emitSse(target, 'tv.shortcuts', tv.shortcuts);
    },
    /** Fails, by name, when a call of the page had no sample answer or was not seen here. */
    async assertAnswered(target) {
      const asked = await target.evaluate(() =>
        performance.getEntriesByType('resource').map((entry) => new URL(entry.name).pathname),
      );
      for (const path of asked) {
        if (isApi(path) && !intercepted.has(path)) problems.add(`left the samples: ${path}`);
      }
      if (problems.size) throw new Error(`calls to the API:\n${[...problems].sort().join('\n')}`);
    },
  };
}
