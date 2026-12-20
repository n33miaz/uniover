// Malformed-input and connect-session probes against a LOCAL API. Prints status per probe; 5xx are defects.
const B = process.env.BASE ?? 'http://127.0.0.1:5080/api/v1', H = { 'content-type': 'application/json', 'x-uniover-client': 'web' };
const l = await (await fetch(B + '/identity/auth/login', { method: 'POST', headers: H, body: JSON.stringify({ email: 'stress-owner@example.test', password: 'StressTest-Pass-12345' }) })).json();
const A = { ...H, authorization: 'Bearer ' + l.accessToken };
const probes = [
  ['login bad json', 'POST', '/identity/auth/login', H, '{"email":'], ['login null body', 'POST', '/identity/auth/login', H, 'null'],
  ['login array', 'POST', '/identity/auth/login', H, '[]'], ['login 1MB', 'POST', '/identity/auth/login', H, JSON.stringify({ email: 'a'.repeat(1e6) })],
  ['login wrong ctype', 'POST', '/identity/auth/login', { 'x-uniover-client': 'web', 'content-type': 'text/plain' }, 'x'],
  ['login unicode', 'POST', '/identity/auth/login', H, JSON.stringify({ email: '\u0000\ud800x@y', password: 'x' })],
  ['connect create', 'POST', '/pc/../tv/connect/sessions', A, '{}'], ['connect session bad guid', 'GET', '/tv/connect/sessions/not-a-guid', A, undefined],
  ['connect session unknown', 'GET', '/tv/connect/sessions/00000000-0000-0000-0000-000000000001', A, undefined],
  ['pc pointer huge', 'POST', '/pc/pointer', A, JSON.stringify({ dx: 1e300, dy: -1e300 })], ['pc key empty', 'POST', '/pc/key', A, '{}'],
  ['pc text 300KB', 'POST', '/pc/text', A, JSON.stringify({ text: 'x'.repeat(3e5) })], ['pc volume NaN-ish', 'POST', '/pc/volume', A, '{"level":"abc"}'],
  ['tv keys empty', 'POST', '/tv/keys', A, '{}'], ['tv shortcuts launch bad id', 'POST', '/tv/shortcuts/xyz/launch', A, '{}'],
  ['agents beacon no auth', 'POST', '/devices/agents/x/beacon', H, '{}'], ['client-events garbage', 'POST', '/devices/client-events', A, '{"events":[{"x":1}]}'],
  ['deep json', 'POST', '/identity/auth/login', H, '['.repeat(5000) + ']'.repeat(5000)],
];
for (const [n, m, p, h, b] of probes) {
  const t = performance.now(); let s;
  try { const r = await fetch(B + p, { method: m, headers: h, body: b, signal: AbortSignal.timeout(20000) }); s = r.status; await r.text(); } catch (e) { s = 'ERR ' + (e.cause?.code ?? e.name); }
  console.log(`${String(s).padEnd(8)} ${(performance.now() - t).toFixed(0).padStart(5)}ms  ${n}`);
}
