import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const read = (name) => readFileSync(new URL(`../www/${name}`, import.meta.url), 'utf8');

const SITE = 'https://site.example';
const PAGE = `${SITE}/tv/?painel=apps`;

/** Runs the script of the page with only what it uses of a browser. */
function open() {
  const status = { textContent: '' };
  const listeners = [];
  const probes = [];
  const left = [];
  const timers = [];
  const window = {
    SITE_ORIGIN: SITE,
    SITE_PAGE: PAGE,
    location: { replace: (url) => left.push(url) },
    setInterval: (run) => timers.push(run),
  };
  const document = {
    getElementById: (id) =>
      id === 'status' ? status : { addEventListener: (_, run) => listeners.push(run) },
  };
  class Image {
    constructor() {
      probes.push(this);
    }
  }
  runInNewContext(read('offline.js'), { window, document, Image, Date });
  return { status, probes, left, tick: () => timers.forEach((run) => run()), tap: () => listeners.forEach((run) => run()) };
}

test('the page has one button and says that the first opening needs the internet', () => {
  const html = read('offline.html');
  assert.equal(html.match(/<button/g).length, 1);
  assert.match(html, />Tentar de novo<\/button>/);
  assert.match(html, /primeira abertura do app precisa de internet/);
});

test('the button opens the page that failed, whoever answers it', () => {
  const page = open();
  page.tap();
  assert.deepEqual(page.left, [PAGE]);
  assert.equal(page.probes.length, 0);
});

test('without a touch it returns to the same page only when the site answers', () => {
  const page = open();
  assert.equal(page.probes.length, 0);
  page.tick();
  assert.ok(page.probes[0].src.startsWith(`${SITE}/icons/`));
  page.probes[0].onerror();
  assert.deepEqual(page.left, []);
  assert.match(page.status.textContent, /Ainda sem resposta/);
  page.tick();
  page.probes[1].onload();
  assert.deepEqual(page.left, [PAGE]);
});
