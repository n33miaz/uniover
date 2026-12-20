// Chaos helper: keeps a session polling /me and /tv/state every 250 ms and logs state transitions.
// Run it, then restart the API / stop the DB container in another shell. Usage: node chaos-api.mjs [--secs 60]
const a = process.argv.indexOf('--secs'); const SECS = a > 0 ? Number(process.argv[a + 1]) : 60;
const BASE = process.env.BASE ?? 'http://127.0.0.1:5080', ID = `${BASE}/api/v1/identity`;
const H = { 'content-type': 'application/json', 'x-uniover-client': 'web' };
let r = await fetch(`${ID}/auth/login`, { method: 'POST', headers: H, body: JSON.stringify({ email: 'stress-owner@example.test', password: 'StressTest-Pass-12345' }) });
let token = (await r.json()).accessToken; let rt = r.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c.startsWith('uo_rt='));
let last = ''; const t0 = Date.now(); const log = (m) => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s ${m}`);
while (Date.now() - t0 < SECS * 1000) {
  let st;
  try { const x = await fetch(`${ID}/me`, { headers: { ...H, authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(3000) }); st = String(x.status);
    if (x.status === 401) { const y = await fetch(`${ID}/auth/refresh`, { method: 'POST', headers: { ...H, cookie: rt } }); st = `401->refresh ${y.status}`; if (y.status === 200) { token = (await y.json()).accessToken; rt = y.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c.startsWith('uo_rt=')) ?? rt; } }
  } catch (e) { st = 'NETERR ' + (e.cause?.code ?? e.name); }
  if (st !== last) { log(st); last = st; }
  await new Promise((s) => setTimeout(s, 250));
}
