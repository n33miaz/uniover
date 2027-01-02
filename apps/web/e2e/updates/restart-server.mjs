// Server of this folder: one address with a server behind it that is replaced, as in a deploy. It serves a build as version
// `a` and, when asked, the next version `b` (../server/next-version.mjs), and answers the API as the signed-in owner of one PC
// and one TV. A replacement closes every open connection at once and the next instance answers from then on.
//
//   node e2e/updates/restart-server.mjs <build folder> <new folder for version b>
//
// Prints `{ "port": N, "control": N }` when ready. Control, on its own port, always answers the whole state:
//   GET /set?version=a|b     which version is served
//   GET /set?next=delivered|lost|bad-gateway|hold
//                            what happens to the next command, once: the PC got it and the answer is lost with the connection;
//                            the connection ends before the PC gets it; the PC got it and the proxy answers 502; it waits
//   GET /set?release=1       lets a held command go on
//   GET /reset               back to the start: version `a`, the first instance, nothing delivered
//   GET /replace?down=0|1    ends every connection, and the next instance answers: at once, or after `DOWN_MS` without any
// `delivered` lists what the PC or the TV did: the path, the body and the instance that carried it. The PC outlives the server
// and does one operation (`X-Operation-Id`) once, as the agent does; `repeated` counts what it only answered again.
import { createServer } from 'node:http';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createAppServer } from '../server/app-server.mjs';
import { createNextVersion } from '../server/next-version.mjs';
import { createOwnerApi } from '../server/owner-api.mjs';

const [buildFolder, nextFolder] = process.argv.slice(2);
if (!buildFolder || !nextFolder) throw new Error('usage: restart-server.mjs <build> <next>');
const rootA = resolve(buildFolder);
const rootB = resolve(nextFolder);
await mkdir(dirname(rootB), { recursive: true });
await createNextVersion(rootA, rootB);

const PERMISSIONS = ['module:tv', 'tv:control', 'tv:power', 'module:training', 'module:pc'];
/** How long nothing answers in `/replace?down=1`; the same value is in `server-replaced.spec.ts`. */
const DOWN_MS = 2_500;
const fresh = () => ({
  version: 'a',
  next: 'none',
  instance: 1,
  down: false,
  held: 0,
  streams: 0,
  streamsOpened: 0,
  delivered: [],
  repeated: 0,
});
let state = fresh();
let letGo = [];
const operations = new Set();
const sockets = new Set();
const streams = new Set();

function json(res, body, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  let text = '';
  for await (const chunk of req) text += chunk;
  return text ? JSON.parse(text) : null;
}

const ownerApi = createOwnerApi({ isOwner: () => true });

async function command(req, res, path) {
  const body = await readBody(req);
  // A held command stays with the instance that took it.
  const { instance } = state;
  const fate = state.next;
  state.next = 'none';
  if (fate === 'hold') {
    state.held++;
    await new Promise((done) => letGo.push(done));
    state.held--;
  }
  if (fate === 'lost') {
    req.socket.destroy();
    return;
  }
  const operation = req.headers['x-operation-id'];
  if (operation !== undefined && operations.has(operation)) state.repeated++;
  else state.delivered.push({ path, body, instance });
  if (operation !== undefined) operations.add(operation);
  if (fate === 'delivered') req.socket.destroy();
  else if (fate === 'bad-gateway')
    res
      .writeHead(502, { 'content-type': 'text/html' })
      .end('<html><body>Bad Gateway</body></html>');
  else if (path.startsWith('/tv/')) json(res, { ok: true, latencyMs: 40 });
  else res.writeHead(204).end();
}

async function api(req, res, pathname) {
  if (pathname === '/health/version') {
    json(res, { version: 'e2e', commit: 'e2e' });
    return true;
  }
  const path = pathname.replace(/^\/api\/v1/, '');
  if (req.method === 'GET' && path === '/identity/me') {
    json(res, {
      id: 'u1',
      email: 'dono@exemplo.com',
      displayName: 'Dono da Casa',
      role: 'owner',
      displayNameConfirmed: true,
      permissions: PERMISSIONS,
    });
    return true;
  }
  if (req.method === 'GET' && path === '/pc/status') {
    json(res, { available: true, online: true, apps: [], capabilities: ['pc.key.v2'] });
    return true;
  }
  if (req.method === 'GET' && path.endsWith('/events')) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    res.write('retry: 1000\n\n');
    streams.add(res);
    state.streamsOpened++;
    res.on('close', () => streams.delete(res));
    return true;
  }
  if (req.method === 'POST' && /^\/(pc\/(key|text|click|key\/release)|tv\/keys)$/.test(path)) {
    await command(req, res, path);
    return true;
  }
  if (req.method === 'POST' && /^\/(pc|tv)\//.test(path)) {
    res.writeHead(204).end();
    return true;
  }
  return ownerApi(req, res, pathname);
}

const app = createAppServer({
  resolveRoot: () => (state.version === 'b' ? rootB : rootA),
  // The browser keeps nothing by itself: what the worker does not hold comes from the server.
  assetCache: 'no-store',
  api,
});
app.on('connection', (socket) => {
  if (state.down) {
    socket.destroy();
    return;
  }
  sockets.add(socket);
  socket.on('close', () => sockets.delete(socket));
});

function replace(leavesAGap) {
  state.instance++;
  state.down = leavesAGap;
  for (const socket of sockets) socket.destroy();
  if (leavesAGap) setTimeout(() => (state.down = false), DOWN_MS);
}

const control = createServer((req, res) => {
  const { pathname, searchParams } = new URL(req.url, 'http://x');
  if (pathname === '/reset') {
    for (const go of letGo.splice(0)) go();
    operations.clear();
    state = fresh();
  }
  if (pathname === '/replace') replace(searchParams.get('down') === '1');
  if (searchParams.has('version')) state.version = searchParams.get('version');
  if (searchParams.has('next')) state.next = searchParams.get('next');
  if (searchParams.has('release')) for (const go of letGo.splice(0)) go();
  json(res, { ...state, streams: streams.size });
});

const listen = (server) =>
  new Promise((done) => server.listen(0, () => done(server.address().port)));
console.log(JSON.stringify({ port: await listen(app), control: await listen(control) }));
