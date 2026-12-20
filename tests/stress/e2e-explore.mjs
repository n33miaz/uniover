// Exploratory browser pass against a LOCAL stack (API serving the built PWA). Reports findings as JSON lines.
// Usage: node e2e-explore.mjs [--base http://127.0.0.1:5080] [--web <apps/web dir>] [--browser chromium|webkit]
// Needs apps/web/node_modules (npm ci) for @playwright/test. Never point it at production.
import { createRequire } from 'node:module';
import path from 'node:path';
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const BASE = opt('base', 'http://127.0.0.1:5080');
const WEB = path.resolve(opt('web', new URL('../../apps/web', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')));
const { chromium, webkit } = createRequire(path.join(WEB, 'package.json'))('@playwright/test');
const engine = opt('browser', 'chromium') === 'webkit' ? webkit : chromium;
const EMAIL = 'stress-owner@example.test', PASSWORD = 'StressTest-Pass-12345';
const WIDTHS = [[360, 740], [390, 844], [412, 915], [1280, 800]];
const ROUTES = ['/', '/entrar', '/conhecer', '/conectar', '/tv', '/pc', '/treino', '/compras', '/ajustes', '/boas-vindas', '/recuperar-senha'];
const out = [];
const note = (kind, detail) => { out.push({ kind, ...detail }); console.log(JSON.stringify({ kind, ...detail })); };

const browser = await engine.launch();
async function newCtx(w, h) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, serviceWorkers: 'block', hasTouch: w < 800, isMobile: w < 800 && engine === chromium });
  return ctx;
}
async function watch(page, tag) {
  page.on('console', (m) => { if (m.type() === 'error') note('console-error', { tag, text: m.text().slice(0, 200), url: page.url() }); });
  page.on('pageerror', (e) => note('page-error', { tag, text: String(e).slice(0, 200), url: page.url() }));
  page.on('response', (r) => { if (r.status() >= 500) note('http-5xx', { tag, status: r.status(), url: r.url() }); });
}
async function doLogin(page) {
  await page.goto(`${BASE}/entrar`);
  await page.getByLabel('E-mail').fill(EMAIL);
  await page.getByLabel('Senha', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/entrar'), { timeout: 15000 }).catch(() => note('login-no-redirect', { url: page.url() }));
  if (page.url().includes('/boas-vindas')) { // first-run onboarding on a fresh account: give the account a name once
    await page.getByLabel('Seu nome').fill('Stress').catch(() => {});
    await page.getByRole('button', { name: 'Continuar' }).click().catch(() => {});
    await page.waitForTimeout(1500);
  }
}
const overflow = (page) => page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));

// 1. anonymous routes and authenticated routes at each width: horizontal overflow, console/5xx, tap targets < 44px
for (const [w, h] of WIDTHS) {
  const ctx = await newCtx(w, h); const page = await ctx.newPage(); await watch(page, `anon@${w}`);
  for (const r of ['/', '/entrar', '/conhecer', '/recuperar-senha']) {
    await page.goto(BASE + r, { waitUntil: 'networkidle' }).catch(() => {});
    const o = await overflow(page); if (o.sw > o.cw + 1) note('horizontal-overflow', { width: w, route: r, scrollWidth: o.sw, clientWidth: o.cw, auth: false });
  }
  await doLogin(page); await watch(page, `auth@${w}`);
  for (const r of ROUTES) {
    await page.goto(BASE + r, { waitUntil: 'networkidle' }).catch(() => {});
    const o = await overflow(page); if (o.sw > o.cw + 1) note('horizontal-overflow', { width: w, route: r, scrollWidth: o.sw, clientWidth: o.cw, auth: true });
    const small = await page.evaluate(() => [...document.querySelectorAll('a,button,[role=button]')].filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && (b.height < 40 || b.width < 40) && getComputedStyle(e).visibility !== 'hidden'; }).length);
    if (small && w < 800) note('small-tap-targets', { width: w, route: r, count: small });
  }
  await ctx.close();
}

const QUICK = argv.includes('--quick');
if (!QUICK) {
// 2. two tabs, same session: refresh both at once (cookie rotation race) and keep using both
{
  const ctx = await newCtx(390, 844); const a = await ctx.newPage(); await watch(a, 'tabA'); await doLogin(a);
  const b = await ctx.newPage(); await watch(b, 'tabB'); await b.goto(BASE + '/tv', { waitUntil: 'networkidle' });
  const refreshes = [];
  ctx.on('response', (r) => { if (r.url().endsWith('/auth/refresh')) refreshes.push(r.status()); });
  await Promise.all([a.reload({ waitUntil: 'networkidle' }), b.reload({ waitUntil: 'networkidle' })]);
  await a.waitForTimeout(1500);
  note('two-tabs-reload', { refreshStatuses: refreshes, tabAUrl: a.url(), tabBUrl: b.url() });
  // wait out the 1-minute access token (API started with -AccessMinutes 1) and use both tabs
  await a.waitForTimeout(65000);
  const urls = [];
  for (const [n, pg] of [['A', a], ['B', b]]) { await pg.goto(BASE + '/pc', { waitUntil: 'networkidle' }).catch(() => {}); urls.push([n, pg.url()]); }
  note('two-tabs-after-expiry', { urls, refreshStatuses: refreshes });
  await ctx.close();
}

// 3. offline -> online while logged in
{
  const ctx = await newCtx(390, 844); const p = await ctx.newPage(); await watch(p, 'offline'); await doLogin(p);
  await p.goto(BASE + '/pc', { waitUntil: 'networkidle' });
  await ctx.setOffline(true); await p.waitForTimeout(4000);
  const offText = await p.evaluate(() => document.body.innerText.slice(0, 200).replace(/\s+/g, ' '));
  await ctx.setOffline(false); await p.waitForTimeout(8000);
  const onText = await p.evaluate(() => document.body.innerText.slice(0, 200).replace(/\s+/g, ' '));
  note('offline-online', { url: p.url(), whileOffline: offText, afterOnline: onText });
  // session survives a reload after the access token expired offline
  await ctx.setOffline(true); await p.waitForTimeout(65000); await ctx.setOffline(false);
  await p.reload({ waitUntil: 'networkidle' }).catch(() => {});
  note('offline-expiry-reload', { url: p.url() });
  await ctx.close();
}
}
await browser.close();
console.log(JSON.stringify({ done: true, findings: out.length }));
