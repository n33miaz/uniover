// Server of silent-update.spec.ts: serves a build as version `a` and, on request, a "next version" `b` (every hashed file
// gets another name, see ../server/next-version.mjs) whose deploy can go wrong in the ways an update has to survive.
//
//   node e2e/update/deploy-server.mjs <build folder> <new folder for version b>
//
// Prints one JSON line when ready: `{ "port": N, "control": N }`. Control, on its own port:
// `GET /set?version=a|b&broken=none|missing|cut&deaf=0|1&owner=0|1` changes what is named and answers the whole state.
//   broken   one code file of version b answers 404 (`missing`) or has its connection dropped (`cut`); `brokenHits` counts it
//   deaf     the worker of version b installs but never obeys SKIP_WAITING, so it never takes over
//   owner    the API answers as the signed-in owner, with a PC that can be controlled
import { createServer } from 'node:http';
import { mkdir, readdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createAppServer } from '../server/app-server.mjs';
import { createNextVersion } from '../server/next-version.mjs';
import { createOwnerApi } from '../server/owner-api.mjs';

const DEAF_WORKER =
  "self.addEventListener('message',e=>{if(e.data&&e.data.type==='SKIP_WAITING')e.stopImmediatePropagation()});\n";
const PC_PERMISSIONS = ['module:tv', 'tv:control', 'module:training', 'module:pc', 'pc:screen'];

const [buildFolder, nextFolder] = process.argv.slice(2);
if (!buildFolder || !nextFolder) throw new Error('usage: deploy-server.mjs <build> <next>');
const rootA = resolve(buildFolder);
const rootB = resolve(nextFolder);
await mkdir(dirname(rootB), { recursive: true });
await createNextVersion(rootA, rootB);
const brokenFile = (await readdir(rootB)).filter((name) => /^chunk-.+\.js$/.test(name)).sort()[0];
if (!brokenFile) throw new Error(`no code file in ${rootB}`);

const state = { version: 'a', broken: 'none', deaf: '0', owner: '0', brokenHits: 0 };

function json(res, body) {
  res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  let text = '';
  for await (const chunk of req) text += chunk;
  return text ? JSON.parse(text) : {};
}

const ownerApi = createOwnerApi({ isOwner: () => state.owner === '1' });

async function api(req, res, pathname) {
  if (pathname === '/health/version') {
    json(res, { version: 'e2e', commit: 'e2e' });
    return true;
  }
  if (state.owner !== '1') return false;
  const path = pathname.replace(/^\/api\/v1/, '');
  if (path === '/identity/me' && req.method === 'GET') {
    json(res, {
      id: 'u1',
      email: 'dono@exemplo.com',
      displayName: 'Dono da Casa',
      role: 'owner',
      displayNameConfirmed: true,
      permissions: PC_PERMISSIONS,
    });
    return true;
  }
  if (path === '/pc/status') {
    json(res, {
      available: true,
      online: true,
      apps: [],
      capabilities: ['pc.rtc.v1', 'pc.screen.v1', 'pc.abs.v1'],
    });
    return true;
  }
  // Only the signalling goes through the API: the other end of the connection is the fake of the test page.
  if (path === '/pc/rtc/offer' && req.method === 'POST') {
    const offer = await readJson(req);
    json(res, {
      sessionId: offer.parentSessionId ? 'e2e-screen' : 'e2e-channel',
      sdp: 'v=0\r\nANSWER',
      token: 'token-de-teste-0123456789abcdefghijklmnop',
      scopes: Array.isArray(offer.scopes) ? offer.scopes : ['pc'],
      expiresInSeconds: 30,
    });
    return true;
  }
  if (path.startsWith('/pc/') && req.method === 'POST') {
    res.writeHead(204).end();
    return true;
  }
  return ownerApi(req, res, pathname);
}

const app = createAppServer({
  resolveRoot: () => (state.version === 'b' ? rootB : rootA),
  transformSw: (body) =>
    state.version === 'b' && state.deaf === '1'
      ? Buffer.concat([Buffer.from(DEAF_WORKER), body])
      : body,
  // The browser keeps nothing by itself: what the worker does not hold comes from the server.
  assetCache: 'no-store',
  beforeAsset: async (req, pathname) => {
    if (state.version !== 'b' || state.broken === 'none' || pathname !== `/${brokenFile}`) return;
    state.brokenHits++;
    if (state.broken === 'cut') req.socket.destroy();
    // The app server answers 404 to whatever fails here.
    throw new Error('broken file');
  },
  api,
});

const control = createServer((req, res) => {
  for (const [key, value] of new URL(req.url, 'http://x').searchParams)
    if (key in state && key !== 'brokenHits') state[key] = value;
  json(res, state);
});

const listen = (server) =>
  new Promise((done) => server.listen(0, () => done(server.address().port)));
console.log(JSON.stringify({ port: await listen(app), control: await listen(control) }));
