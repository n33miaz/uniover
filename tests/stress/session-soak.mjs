// Session soak probe: proves a session survives the access token expiring AND a lost refresh response.
// LOCAL stack only, never production. Creates its own throwaway account (random e-mail on example.test) directly in the
// local Postgres through `docker exec ... psql`, signs in with a device key, idles past the access token lifetime,
// sends one refresh whose response is dropped on purpose (the server rotates, the client never sees the new cookie),
// then recovers with the device-key proof (ADR 0015) and checks the next authenticated call works without a new sign-in.
//
// Usage: node session-soak.mjs [--fast] [--wait-min 11] [--base URL] [--pg-container NAME] [--pg-user postgres]
//                              [--pg-db uniover] [--pg-schema identity] [--keep-account]
//   --wait-min N   minutes to idle before the refresh (default 11, past the old 10 minute access token window)
//   --fast         smoke run: idle only (server access lifetime + --skew-sec + --margin-sec) instead of --wait-min; start the
//                  API with `start-api.ps1 -AccessMinutes 1` so that is about 95 seconds
//   --skew-sec N   JWT clock skew the API tolerates (default 30)
//   --margin-sec N extra seconds in --fast mode (default 5)
//   --recover-delay-sec N  pause between the lost refresh and the recovery (default 4, above the 3 s reuse grace)
// Exit code 0 on PASS, 1 on FAIL, 2 when the probe could not run (no stack, no account).
import { generateKeyPairSync, pbkdf2Sync, randomBytes, randomUUID, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const argv = process.argv.slice(2);
const flag = (k) => argv.includes(`--${k}`);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : d; };
const BASE = opt('base', process.env.BASE ?? 'http://127.0.0.1:5080');
const ID = `${BASE}/api/v1/identity`;
const WAIT_MIN = Number(opt('wait-min', '11'));
const MARGIN_SEC = Number(opt('margin-sec', '5'));
const RECOVER_DELAY_SEC = Number(opt('recover-delay-sec', '4')); // must exceed the API reuse grace (3 s by default), else the challenge answers 409
const SKEW_SEC = Number(opt('skew-sec', '30')); // the API accepts an expired access token for this long (JWT clock skew)
const FAST = flag('fast');
const PG = { container: opt('pg-container', 'uo-stress-pg'), user: opt('pg-user', 'postgres'), db: opt('pg-db', 'uniover'), schema: opt('pg-schema', 'identity') };
const H = { 'content-type': 'application/json', 'x-uniover-client': 'web' };

const t0 = performance.now();
const stamp = () => `${((performance.now() - t0) / 1000).toFixed(1).padStart(7)}s`;
const log = (m) => console.log(`${stamp()} ${m}`);
const steps = [];
const checks = [];
const step = async (name, fn) => { const s = performance.now(); try { return await fn(); } finally { steps.push([name, performance.now() - s]); } };
const check = (name, ok, detail = '') => { checks.push([name, ok, detail]); log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); return ok; };
const cookieOf = (r) => (r.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).find((c) => c.startsWith('uo_rt='));
const http = (url, init = {}) => fetch(url, { ...init, signal: AbortSignal.timeout(15000) });
const b64u = (b) => Buffer.from(b).toString('base64url');

// --- provisioning (throwaway account in the local database) ---
const psql = (sql) => execFileSync('docker', ['exec', '-i', PG.container, 'psql', '-U', PG.user, '-d', PG.db, '-v', 'ON_ERROR_STOP=1', '-tA', '-c', sql], { encoding: 'utf8', env: { ...process.env, MSYS_NO_PATHCONV: '1' } }).trim();
// ASP.NET Core Identity PasswordHasher V3 layout: 0x01 | prf (0=SHA1,1=SHA256,2=SHA512) | iterations | salt length | salt | subkey.
function hashPassword(password) {
  const salt = randomBytes(16), iter = 100000, sub = pbkdf2Sync(password, salt, iter, 32, 'sha512');
  const head = Buffer.alloc(13); head[0] = 1; head.writeUInt32BE(2, 1); head.writeUInt32BE(iter, 5); head.writeUInt32BE(salt.length, 9);
  return Buffer.concat([head, salt, sub]).toString('base64');
}
const userId = randomUUID();
const email = `soak-probe-${randomBytes(4).toString('hex')}@example.test`;
const password = `Soak-${randomBytes(12).toString('base64url')}-1aA`;
let provisioned = false;

async function cleanup() {
  if (!provisioned || flag('keep-account')) return;
  try { psql(`DELETE FROM ${PG.schema}.users WHERE id = '${userId}'`); log('throwaway account removed'); }
  catch (e) { log(`could not remove throwaway account ${userId}: ${e.message.split('\n')[0]}`); }
}

function fail(msg) { check(msg, false); return false; }

async function main() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const spki = b64u(publicKey.export({ type: 'spki', format: 'der' }));

  await step('provision account', async () => {
    try {
      psql(`INSERT INTO ${PG.schema}.users (id, email, display_name, password_hash, created_at, failed_login_count, role, predates_module_invites) VALUES ('${userId}', '${email}', 'Soak Probe', '${hashPassword(password)}', now(), 0, 'guest', false)`);
      provisioned = true;
    } catch (e) { throw Object.assign(new Error(`cannot create the throwaway account (${e.message.split('\n')[0]})`), { exitCode: 2 }); }
  });
  log(`account ${email} created`);

  let access, cookie, lifetime;
  await step('sign in', async () => {
    const r = await http(`${ID}/auth/login`, { method: 'POST', headers: { ...H, 'x-uniover-device-key': spki }, body: JSON.stringify({ email, password }) });
    if (r.status !== 200) throw Object.assign(new Error(`login answered ${r.status}: ${(await r.text()).slice(0, 200)}`), { exitCode: 2 });
    const j = await r.json(); access = j.accessToken; lifetime = j.expiresIn; cookie = cookieOf(r);
  });
  if (!check('signed in with a refresh cookie and device key', !!access && !!cookie, `access lifetime ${lifetime}s`)) return false;

  const waitMs = FAST ? (lifetime + SKEW_SEC + MARGIN_SEC) * 1000 : WAIT_MIN * 60 * 1000;
  log(`idling ${(waitMs / 1000).toFixed(0)}s (${FAST ? 'fast: access lifetime + skew + margin' : `--wait-min ${WAIT_MIN}`})`);
  await step('idle', () => new Promise((s) => setTimeout(s, waitMs)));

  const me = (token) => http(`${ID}/me`, { headers: { ...H, authorization: `Bearer ${token}` } });
  const expired = await me(access);
  if (!check('old access token is rejected after the wait', expired.status === 401, `status ${expired.status}`)) return false;

  // Refresh whose response is dropped: the server rotates, the client throws the answer (and the new cookie) away.
  const staleCookie = cookie;
  await step('refresh (response dropped)', async () => {
    const r = await http(`${ID}/auth/refresh`, { method: 'POST', headers: { ...H, cookie: staleCookie } });
    await r.body?.cancel();
    check('server rotated the token (response then dropped)', r.status === 200, `status ${r.status}`);
  });

  await new Promise((r) => setTimeout(r, RECOVER_DELAY_SEC * 1000));
  // The client never saw the new cookie, so it holds the rotated one. A device-key proof recovers it exactly once.
  let c;
  await step('recovery challenge', async () => {
    const r = await http(`${ID}/auth/refresh/challenge`, { method: 'POST', headers: { ...H, cookie: staleCookie } });
    c = { status: r.status, body: r.status === 200 ? await r.json() : await r.text() };
  });
  if (!check('server issued a recovery challenge', c.status === 200 && !!c.body.challenge, `status ${c.status}`)) return false;

  const [chId, nonce] = c.body.challenge.split('.');
  const message = Buffer.from(`uniover-refresh-recovery|v1|${c.body.familyId}|${chId}|${nonce}`, 'utf8');
  const proof = b64u(sign('sha256', message, { key: privateKey, dsaEncoding: 'ieee-p1363' }));
  let rec;
  await step('recover refresh', async () => {
    const r = await http(`${ID}/auth/refresh`, { method: 'POST', headers: { ...H, cookie: staleCookie, 'x-uniover-recovery-challenge': c.body.challenge, 'x-uniover-recovery-proof': proof } });
    rec = { status: r.status, cookie: cookieOf(r), body: r.status === 200 ? await r.json() : await r.text() };
  });
  if (!check('recovery refresh accepted', rec.status === 200 && !!rec.body.accessToken, `status ${rec.status}`)) return false;

  let after;
  await step('authenticated call after recovery', async () => { after = await me(rec.body.accessToken); });
  check('next authenticated call succeeds without a new sign-in', after.status === 200, `status ${after.status}`);

  await step('refresh with the recovered cookie', async () => {
    const r = await http(`${ID}/auth/refresh`, { method: 'POST', headers: { ...H, cookie: rec.cookie ?? '' } });
    check('session keeps refreshing after recovery', r.status === 200, `status ${r.status}`);
  });
  return checks.every(([, ok]) => ok);
}

let ok = false, code = 1;
try { ok = await main(); if (!ok) code = 1; }
catch (e) { log(`error: ${e.message}`); code = e.exitCode ?? 1; ok = false; checks.push(['probe error', false, e.message]); }
finally { await cleanup(); }

console.log('\nTimings:');
for (const [n, ms] of steps) console.log(`  ${n.padEnd(40)} ${(ms / 1000).toFixed(2)}s`);
console.log(`\n${ok ? 'PASS' : 'FAIL'} session soak (${FAST ? 'fast' : `wait ${WAIT_MIN} min`}) total ${((performance.now() - t0) / 1000).toFixed(1)}s`);
process.exit(ok ? 0 : code);
