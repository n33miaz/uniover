// Pairing and agent-presence load against a LOCAL API: N fake agents pair concurrently, then beacon.
// Usage: node pairing-load.mjs [--n 30] [--base URL]   (start the API with -RelaxLimits)
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const BASE = opt('base', 'http://127.0.0.1:5080'), N = Number(opt('n', '30'));
const ID = `${BASE}/api/v1/identity`, DV = `${BASE}/api/v1/devices`;
const H = { 'content-type': 'application/json', 'x-uniover-client': 'web' };
const lat = {}, codes = {};
async function call(label, url, init) {
  const t = performance.now(); let r, text = '';
  try { r = await fetch(url, { ...init, signal: AbortSignal.timeout(30000) }); text = await r.text(); } catch (e) { text = String(e); }
  (lat[label] ??= []).push(performance.now() - t); const k = `${label}:${r?.status ?? 'ERR'}`; codes[k] = (codes[k] ?? 0) + 1;
  return { r, text, json: () => { try { return JSON.parse(text); } catch { return null; } } };
}
const p = (a, q) => { const s = [...a].sort((x, y) => x - y); return +s[Math.min(s.length - 1, Math.floor(q * s.length))].toFixed(1); };
const lg = await call('login', `${ID}/auth/login`, { method: 'POST', headers: H, body: JSON.stringify({ email: 'stress-owner@example.test', password: 'StressTest-Pass-12345' }) });
const A = { ...H, authorization: `Bearer ${lg.json().accessToken}` };
const agents = await Promise.all(Array.from({ length: N }, async (_, i) => {
  const st = await call('pairing-start', `${DV}/pairing/start`, { method: 'POST', headers: H, body: JSON.stringify({ agentName: `stress-pc-${i}`, platform: 'windows', agentVersion: '0.0.0', machineHash: String(i).padStart(64, "0").replace(/[^0-9]/g, "a") }) });
  const s = st.json(); if (!s?.userCode) return null;
  const ap = await call('pairing-approve', `${DV}/pairing/approve-own`, { method: 'POST', headers: A, body: JSON.stringify({ userCode: s.userCode, name: `Stress PC ${i}` }) });
  const po = await call('pairing-poll', `${DV}/pairing/poll`, { method: 'POST', headers: H, body: JSON.stringify({ pairingId: s.pairingId, deviceCode: s.deviceCode }) });
  return { ap: ap.r?.status, poll: po.json(), approve: ap.json() };
}));
const ok = agents.filter((a) => a?.poll?.deviceToken);
console.error(`paired ${ok.length}/${N}`);
// beacons with device tokens
for (let round = 0; round < 3; round++) {
  await Promise.all(ok.map((a) => call('beacon', `${DV}/agents/${a.poll.agentId}/beacon`, { method: 'POST', headers: { ...H, authorization: `Bearer ${a.poll.deviceToken}` }, body: '{}' })));
}
const list = await call('list-agents', `${DV}/agents`, { headers: A });
console.log(JSON.stringify({ n: N, paired: ok.length, listAgents: list.r?.status, agentsListed: list.json()?.items?.length ?? list.json()?.length,
  latencyMs: Object.fromEntries(Object.entries(lat).map(([k, v]) => [k, { n: v.length, p50: p(v, .5), p95: p(v, .95) }])), codes }, null, 1));
