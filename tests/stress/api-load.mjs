// Load and race scenarios against a LOCAL UniOver API (never production).
// Usage: node api-load.mjs <scenario> [--base URL] [--n 100] [--secs 30] [--email E] [--password P]
// Scenarios: login | mix | refresh-race | sse | tokens | ratelimit
const argv = process.argv.slice(2);
const scenario = argv[0] ?? 'mix';
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i > 0 ? argv[i + 1] : d; };
const BASE = opt('base', 'http://127.0.0.1:5080');
const N = Number(opt('n', '100'));
const SECS = Number(opt('secs', '30'));
const EMAIL = opt('email', 'stress-owner@example.test');
const PASSWORD = opt('password', 'StressTest-Pass-12345');
const ID = `${BASE}/api/v1/identity`;
const HDR = { 'content-type': 'application/json', 'x-uniover-client': 'web' };

const stats = new Map(); // label -> {lat:[], codes:{}}
function rec(label, ms, code) {
  const s = stats.get(label) ?? { lat: [], codes: {} };
  s.lat.push(ms); s.codes[code] = (s.codes[code] ?? 0) + 1; stats.set(label, s);
}
const pct = (a, p) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
function report(extra = {}) {
  const out = {};
  for (const [k, s] of stats) {
    const total = s.lat.length;
    const bad = Object.entries(s.codes).filter(([c]) => c === 'ERR' || Number(c) >= 500).reduce((a, [, n]) => a + n, 0);
    out[k] = { n: total, p50: +pct(s.lat, .5).toFixed(1), p95: +pct(s.lat, .95).toFixed(1), p99: +pct(s.lat, .99).toFixed(1),
      max: +Math.max(...s.lat).toFixed(1), error5xx_or_net: bad, codes: s.codes };
  }
  console.log(JSON.stringify({ scenario, n: N, secs: SECS, ...extra, results: out }, null, 1));
}
async function call(label, url, init = {}) {
  const t = performance.now();
  try {
    const r = await fetch(url, { ...init, signal: AbortSignal.timeout(30000) });
    const text = await r.text();
    rec(label, performance.now() - t, r.status);
    return { r, text };
  } catch (e) { rec(label, performance.now() - t, 'ERR'); return { r: null, text: String(e) }; }
}
const cookieOf = (r) => (r?.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).find((c) => c.startsWith('uo_rt='));
async function login(label = 'login') {
  const { r, text } = await call(label, `${ID}/auth/login`, { method: 'POST', headers: HDR, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) });
  if (!r || r.status !== 200) return null;
  return { token: JSON.parse(text).accessToken, rt: cookieOf(r) };
}
const auth = (s) => ({ ...HDR, authorization: `Bearer ${s.token}`, cookie: s.rt });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (scenario === 'login') {
  const sessions = await Promise.all(Array.from({ length: N }, () => login()));
  report({ sessionsOk: sessions.filter(Boolean).length });
} else if (scenario === 'mix') {
  const sessions = (await Promise.all(Array.from({ length: N }, () => login()))).filter(Boolean);
  console.error(`logged in ${sessions.length}/${N}`);
  const end = performance.now() + SECS * 1000;
  const paths = ['/api/v1/identity/me', '/api/v1/devices/agents', '/api/v1/tv/state', '/api/v1/tv/shortcuts', '/api/v1/pc/status', '/api/v1/devices/agents/beacons', '/api/v1/tv/layout'];
  await Promise.all(sessions.map(async (s, i) => {
    while (performance.now() < end) {
      const p = paths[Math.floor(Math.random() * paths.length)];
      await call(p, BASE + p, { headers: auth(s) });
      if (Math.random() < 0.02) {
        const { r, text } = await call('refresh', `${ID}/auth/refresh`, { method: 'POST', headers: { ...HDR, cookie: s.rt } });
        if (r?.status === 200) { s.token = JSON.parse(text).accessToken; s.rt = cookieOf(r) ?? s.rt; }
      }
      await sleep(50 + Math.random() * 150);
    }
  }));
  report({ sessionsOk: sessions.length });
} else if (scenario === 'refresh-race') {
  // two-tab case: the same refresh cookie sent K times concurrently.
  const K = N;
  let broken = 0, trials = Number(opt('trials', '5'));
  for (let t = 0; t < trials; t++) {
    const s = await login(); if (!s) { console.error('login failed'); break; }
    const res = await Promise.all(Array.from({ length: K }, () => call('refresh-same-cookie', `${ID}/auth/refresh`, { method: 'POST', headers: { ...HDR, cookie: s.rt } })));
    const fresh = res.map((x) => cookieOf(x.r)).filter(Boolean);
    // can the newest cookie still refresh? (session must survive a benign double-submit)
    const probe = await call('refresh-after-race', `${ID}/auth/refresh`, { method: 'POST', headers: { ...HDR, cookie: fresh.at(-1) ?? s.rt } });
    if (probe.r?.status !== 200) broken++;
  }
  report({ trials, sessionsKilledByRace: broken });
} else if (scenario === 'sse') {
  const s = await login();
  const tk = await call('stream-ticket', `${ID}/auth/stream-ticket`, { method: 'POST', headers: auth(s) });
  const sc = (tk.r.headers.getSetCookie() ?? []).map((c) => c.split(';')[0]).join('; ');
  const open = async (path) => {
    const t = performance.now();
    const r = await fetch(BASE + path, { headers: { cookie: sc, accept: 'text/event-stream' }, signal: AbortSignal.timeout(8000) }).catch(() => null);
    rec(`sse ${path}`, performance.now() - t, r?.status ?? 'ERR');
    return r;
  };
  const rs = await Promise.all(Array.from({ length: N }, () => open('/api/v1/tv/events')));
  const rs2 = await Promise.all(Array.from({ length: N }, () => open('/api/v1/devices/events')));
  await sleep(1000);
  for (const r of [...rs, ...rs2]) r?.body?.cancel().catch(() => {});
  report({ ticketCookies: sc.split(';').length });
} else if (scenario === 'tokens') {
  const s = await login();
  const bad = {
    none: {}, garbage: { authorization: 'Bearer abc' }, tampered: { authorization: `Bearer ${s.token.slice(0, -3)}AAA` },
    alg_none: { authorization: 'Bearer ' + Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url') + '.' + s.token.split('.')[1] + '.' },
  };
  for (const [k, h] of Object.entries(bad)) await call(`me:${k}`, `${ID}/me`, { headers: { ...HDR, ...h } });
  await call('me:valid', `${ID}/me`, { headers: auth(s) });
  // logout then reuse the old access token and old refresh cookie
  await call('logout', `${ID}/auth/logout`, { method: 'POST', headers: auth(s) });
  await call('me:after-logout', `${ID}/me`, { headers: auth(s) });
  await call('refresh:after-logout', `${ID}/auth/refresh`, { method: 'POST', headers: { ...HDR, cookie: s.rt } });
  report();
} else if (scenario === 'ratelimit') {
  await Promise.all(Array.from({ length: N }, () => login('login')));
  await Promise.all(Array.from({ length: N }, () => call('login-badpw', `${ID}/auth/login`, { method: 'POST', headers: HDR, body: JSON.stringify({ email: EMAIL, password: 'wrong-password-123' }) })));
  report();
} else { console.error('unknown scenario'); process.exit(2); }
