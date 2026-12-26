import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { formatReport } from '../lib/compare.mjs';
import { recordPage } from '../lib/page-record.mjs';
import { SiteKeptChanging, comparePages, createRedeploys } from '../lib/redeploys.mjs';

const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);

const record = (commit, { before = commit, dom = ['0 main'] } = {}) => ({
  path: '/',
  title: 'UniOver',
  themeColor: '#fff',
  commitBefore: before,
  commit,
  assets: [`/main-${commit}.js`],
  dom,
  landmarks: [],
});
const pair = (web, app) => ({ web, app, notes: [] });
const equal = pair(record(NEW), record(NEW));
const changed = pair(record(OLD), record(NEW));

/** Compares pages whose successive readings are in `readings`, by name, and tells what was read and waited for. */
function compare(readings, redeploys = createRedeploys()) {
  const calls = [];
  const next = Object.fromEntries(
    Object.entries(readings).map(([name, list]) => [name, [...list]]),
  );
  const results = comparePages(
    Object.keys(readings).map((name) => ({ name })),
    {
      redeploys,
      waitForStableSite: async () => calls.push('wait'),
      readPairs: async (pages) => {
        calls.push(pages.map(({ name }) => name).join(' '));
        return pages.map(({ name }) => next[name].shift());
      },
    },
  );
  return { calls, results };
}

test('a page read from two versions is read again and passes when they are the same', async () => {
  const { calls, results } = compare({ home: [equal], tv: [changed, equal], pc: [equal] });
  assert.deepEqual(
    (await results).map(({ route, differences }) => [route, differences]),
    [
      ['home', []],
      ['tv', []],
      ['pc', []],
    ],
  );
  assert.deepEqual(calls, ['wait', 'home tv pc', 'wait', 'tv']);
  const [home, tv] = formatReport(await results).split('## tv');
  assert.doesNotMatch(home, /read again/);
  assert.match(tv, new RegExp(`read again.*${OLD}.*${NEW}`));
});

test('a difference in the same version fails without a new reading', async () => {
  const other = pair(record(NEW), record(NEW, { dom: ['0 main', '1 p "x"'] }));
  const { calls, results } = compare({ home: [other, equal] });
  assert.deepEqual(
    (await results)[0].differences.map(({ field }) => field),
    ['dom'],
  );
  assert.deepEqual(calls, ['wait', 'home']);
});

test('a difference in the same version is the verdict even when another page changed', async () => {
  const other = pair(record(NEW), record(NEW, { dom: ['0 main', '1 p "x"'] }));
  const mixed = pair(record(NEW, { before: OLD }), record(NEW));
  const { calls, results } = compare({ home: [other, equal], tv: [mixed, equal] });
  assert.deepEqual(
    (await results).map(({ differences }) => differences.map(({ field }) => field)),
    [['dom'], ['commit']],
  );
  assert.deepEqual(calls, ['wait', 'home tv']);
});

test('a difference after the new reading still fails', async () => {
  const other = pair(record(NEW), record(NEW, { dom: ['0 main', '1 p "x"'] }));
  const { results } = compare({ home: [changed, other] });
  assert.deepEqual(
    (await results)[0].differences.map(({ field }) => field),
    ['dom'],
  );
});

test('a page whose version changed while it was read is read again', async () => {
  const mixed = pair(record(NEW, { before: OLD }), record(NEW, { before: OLD }));
  const { calls, results } = compare({ home: [mixed, equal] });
  assert.deepEqual((await results)[0].differences, []);
  assert.deepEqual(calls, ['wait', 'home', 'wait', 'home']);
});

test('above the limit, which is 3 for the whole run, the site kept changing', async () => {
  const redeploys = createRedeploys();
  await compare({ home: [changed, changed, equal] }, redeploys).results;
  const { calls, results } = compare({ tv: [changed, changed, equal] }, redeploys);
  await assert.rejects(results, (error) => {
    assert.ok(error instanceof SiteKeptChanging);
    assert.match(error.message, /the site kept changing.*limit is 3/is);
    assert.match(error.message, new RegExp(`tv.*${OLD}.*${NEW}`));
    return true;
  });
  assert.deepEqual(calls, ['wait', 'tv', 'wait', 'tv']);
});

test('the limit is a parameter', async () => {
  await assert.rejects(
    compare({ home: [changed, equal] }, createRedeploys(0)).results,
    /limit is 0/,
  );
  const { results } = compare({ home: [changed, equal] }, createRedeploys(1));
  assert.deepEqual((await results)[0].differences, []);
});

test('--max-redeploys is read and checked', () => {
  const run = fileURLToPath(new URL('../run.mjs', import.meta.url));
  const { status, stderr } = spawnSync(process.execPath, [run, '--max-redeploys', 'many'], {
    encoding: 'utf8',
  });
  assert.equal(status, 1);
  assert.match(stderr, /--max-redeploys must be a number, zero or more/);
});

test('a page record has the version from before the page opened and from after it was read', async () => {
  const browser = await chromium.launch();
  let commit = OLD;
  const server = createServer((request, response) => {
    if (request.url === '/health/version') {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ commit }));
      return;
    }
    if (request.url === '/') commit = NEW;
    response.setHeader('content-type', 'text/html');
    response.end('<main>page</main>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = new URL(`http://127.0.0.1:${server.address().port}`);
    const options = { settleMs: 10, timeoutMs: 10_000 };
    const page = await browser.newPage();
    const read = await recordPage(page, base, { name: 'home', path: '/' }, options);
    assert.deepEqual([read.commitBefore, read.commit], [OLD, NEW]);
  } finally {
    await browser.close();
    server.close();
  }
});
