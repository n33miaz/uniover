// Compares the installed Android app with the site in a mobile browser. See README.md for the parameters.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { digest, formatReport } from './lib/compare.mjs';
import { DEFAULT_LOADS_MS, pairSides, readEnvironment, recordPage } from './lib/page-record.mjs';
import {
  DEFAULT_MAX_REDEPLOYS,
  SiteKeptChanging,
  comparePages,
  createRedeploys,
  readCommit,
} from './lib/redeploys.mjs';
import { findSetup, readSetups } from './lib/setups.mjs';
import { openApp, openBrowser, screenshotDifference } from './lib/sides.mjs';
import { prepareSignedIn } from './lib/signed-in.mjs';

const readJson = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const { siteOrigin } = readJson('../app.config.json');

const { values } = parseArgs({
  options: {
    base: { type: 'string', default: siteOrigin },
    out: { type: 'string', default: 'results' },
    package: { type: 'string', default: 'br.uniover.app' },
    profile: { type: 'string', default: 'Pixel 7' },
    setup: { type: 'string' },
    retries: { type: 'string', default: '1' },
    'max-redeploys': { type: 'string', default: String(DEFAULT_MAX_REDEPLOYS) },
    'box-tolerance': { type: 'string', default: '2' },
    'screenshot-threshold': { type: 'string', default: '0.2' },
    'settle-ms': { type: 'string', default: '1500' },
    'timeout-ms': { type: 'string', default: '60000' },
    'loads-ms': { type: 'string', default: String(DEFAULT_LOADS_MS) },
    sabotage: { type: 'boolean', default: false },
  },
});

function numberOption(name) {
  const value = Number(values[name]);
  if (values[name].trim() === '' || !(value >= 0)) {
    throw new Error(`--${name} must be a number, zero or more`);
  }
  return value;
}

const base = new URL(values.base);
if (base.protocol !== 'https:' || base.href !== `${base.origin}/`) {
  throw new Error('--base must be an https origin, without a path');
}
const retries = Math.floor(numberOption('retries'));
const redeploys = createRedeploys(Math.floor(numberOption('max-redeploys')));
const boxTolerance = numberOption('box-tolerance');
const screenshotThreshold = numberOption('screenshot-threshold');
const timing = {
  settleMs: numberOption('settle-ms'),
  timeoutMs: numberOption('timeout-ms'),
  loadsMs: numberOption('loads-ms'),
};
const setup = findSetup(readSetups(), values.setup);

/**
 * The free host sleeps, and a deploy serves two versions for a while: waits until five answers in a row, three seconds
 * apart, come from the same commit.
 */
async function waitForStableSite(origin) {
  const deadline = Date.now() + 300_000;
  let previous;
  let equal = 0;
  for (;;) {
    try {
      const commit = await readCommit(origin);
      equal = commit && commit === previous ? equal + 1 : 1;
      previous = commit;
      if (commit && equal === 5) return;
    } catch {
      previous = undefined;
    }
    if (Date.now() > deadline) throw new Error(`${origin} was not stable for 5 minutes`);
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  }
}

async function recordSide(side, page, pages, partners, out) {
  const samples = setup.signedIn ? await prepareSignedIn(page) : null;
  const records = [];
  for (const [index, screen] of pages.entries()) {
    try {
      const options = { ...timing, samples, partner: partners[index] };
      const record = await recordPage(page, base, screen, options);
      await samples?.assertAnswered(page);
      let screenshot = null;
      try {
        screenshot = await page.screenshot({ timeout: 20_000 });
        writeFileSync(join(out, `${index}-${side}.png`), screenshot);
      } catch (error) {
        console.warn(`no ${side} screenshot of ${screen.name}: ${error.message.split('\n')[0]}`);
      }
      const saved = { ...record, domDigest: digest(record.dom) };
      writeFileSync(join(out, `${index}-${side}.json`), JSON.stringify(saved, null, 2));
      console.log(`${side} ${screen.name} -> ${record.path} (${record.dom.length} elements)`);
      records.push({ record, screenshot });
    } catch (error) {
      const image = await page.screenshot({ timeout: 20_000 }).catch(() => null);
      if (image) writeFileSync(join(out, `${index}-${side}-failed.png`), image);
      throw new Error(`${screen.name} in the ${side}: ${error.message}`, { cause: error });
    }
  }
  return records;
}

/** Reads `pages` on both sides, each from a clean start, and returns a `{ web, app, notes }` for each one. */
async function readPairs(pages, out) {
  mkdirSync(out, { recursive: true });
  const app = await openApp({ packageName: values.package, siteOrigin, setup, ...timing });
  let browser;
  try {
    const { environment, webViewVersion, androidVersion } = app;
    browser = await openBrowser(environment, { profile: values.profile, siteOrigin, ...timing });
    const versions = { androidVersion, webViewVersion, browserVersion: browser.browser.version() };
    const details = JSON.stringify({ ...versions, ...environment }, null, 2);
    writeFileSync(join(out, 'environment.json'), details);
    console.log(details);

    // The sabotage run proves that the check can fail: the browser opens the next page of the list instead.
    const webPages = values.sabotage ? [...pages.slice(1), pages[0]] : pages;
    const partners = pages.map(() => pairSides());
    const webPartners = partners.map(([web]) => web);
    const appPartners = partners.map(([, inApp]) => inApp);
    const [web, inApp] = await Promise.all([
      recordSide('web', browser.page, webPages, webPartners, out),
      recordSide('app', app.page, pages, appPartners, out),
    ]);
    if (JSON.stringify(await readEnvironment(app.page)) !== JSON.stringify(environment)) {
      throw new Error('the window of the app changed during the comparison');
    }
    const pairs = [];
    for (const index of pages.keys()) {
      const notes = [];
      if (web[index].screenshot && inApp[index].screenshot) {
        const share = await screenshotDifference(
          browser.browser,
          web[index].screenshot,
          inApp[index].screenshot,
        );
        const verdict = share > screenshotThreshold ? 'ABOVE the threshold, look at them' : 'ok';
        notes.push(`${(share * 100).toFixed(1)}% of the screenshot differs (${verdict}).`);
      } else {
        notes.push('no screenshot comparison.');
      }
      pairs.push({ web: web[index].record, app: inApp[index].record, notes });
    }
    return pairs;
  } catch (error) {
    // What the device shows is the best clue when the app never reached the site.
    const image = await app.screenshotDevice().catch(() => null);
    if (image) writeFileSync(join(out, 'device.png'), image);
    throw error;
  } finally {
    await browser?.close();
    await app.close();
  }
}

const attempt = (out) =>
  comparePages(setup.pages, {
    // The files of a new reading stay beside the ones of the first.
    readPairs: (pages, reading) =>
      readPairs(pages, reading ? join(out, `reading-${reading + 1}`) : out),
    waitForStableSite: () =>
      Promise.all([...new Set([siteOrigin, base.origin])].map(waitForStableSite)),
    redeploys,
    boxTolerance,
  });

let passed = false;
let keptChanging = false;
for (let number = 1; number <= retries + 1 && !passed && !keptChanging; number++) {
  const out = join(values.out, `attempt-${number}`);
  let report;
  try {
    const results = await attempt(out);
    passed = results.every((result) => result.differences.length === 0);
    report = formatReport(results);
  } catch (error) {
    console.error(error);
    // The limit is for the whole run: another attempt would start with none left.
    keptChanging = error instanceof SiteKeptChanging;
    report = `${keptChanging ? '' : 'The check could not run: '}${error.message}\n`;
  }
  report = `# ${setup.name}, attempt ${number}: ${passed ? 'equal' : 'FAILED'}\n\n${report}\n`;
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'report.md'), report);
  console.log(report);
  if (process.env.GITHUB_STEP_SUMMARY) {
    // A summary is limited to 1 MB; the whole report is in the uploaded files.
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report.slice(0, 100_000)}\n`);
  }
}
process.exit(passed ? 0 : 1);
