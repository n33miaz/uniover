// Núcleo do servidor de teste do e2e e da auditoria: entrega uma pasta de build como a API entrega (mesmo contrato
// do index.html). Troca __CSP_NONCE__ por um nonce novo a cada resposta, troca <!--uniover:manifest--> pelos links
// do manifest do módulo e envia a CSP padrão da API. Limitação conhecida: esta cópia da CSP pode divergir da da
// API; o teste contra o contêiner real repete a checagem.
import { createServer } from 'node:http';
import { runInNewContext } from 'node:vm';
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';

// Módulos com manifest próprio (a mesma lista de src/app/core/modules/module-slugs.ts).
const SCOPED_SLUGS = ['tv', 'treino', 'pc'];

const CSP_TEMPLATE =
  "default-src 'self'; script-src 'self'; style-src 'self' 'nonce-{nonce}'; img-src 'self' data:; " +
  "font-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; object-src 'none'; " +
  "base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

// O mesmo texto de SecurityHeadersOptions.TrustedTypesDirectives, no cabeçalho que só relata (o padrão da API). O cookie
// `trusted-types=enforce` pede o modo que barra, só para a sessão do teste que o gravou.
const TRUSTED_TYPES = "require-trusted-types-for 'script'; trusted-types angular uniover#sw";

// O único script em linha aceito: o mapa de importações do index.html servido, pelo hash do texto (SecurityHeaders.cs).
function allowImportMap(html) {
  const map = /<script type="importmap">(.*?)<\/script>/s.exec(html)?.[1];
  if (!map) return CSP_TEMPLATE;
  const hash = createHash('sha256').update(map).digest('base64');
  return CSP_TEMPLATE.replace("script-src 'self'", `script-src 'self' 'sha256-${hash}'`);
}

function policyHeaders(req, nonce, html) {
  const policy = allowImportMap(html).replace('{nonce}', nonce);
  return /(?:^|;\s*)trusted-types=enforce(?:;|$)/.test(req.headers.cookie ?? '')
    ? { 'content-security-policy': `${policy}; ${TRUSTED_TYPES}` }
    : {
        'content-security-policy': policy,
        'content-security-policy-report-only': TRUSTED_TYPES,
      };
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
};

// O apple-touch-icon sai com a versão do conteúdo, lida do app-identity.json do build (como a API faz).
async function manifestLinks(root, pathname) {
  const slug = pathname.split('/')[1];
  const base = SCOPED_SLUGS.includes(slug) ? `/${slug}` : '';
  let touch = `${base}/apple-touch-icon.png`;
  try {
    const identity = JSON.parse(await readFile(join(root, 'app-identity.json'), 'utf8'));
    touch = identity[base ? slug : 'root']?.appleTouchIcon ?? touch;
  } catch {
    // Build sem o arquivo: o endereço sem versão.
  }
  return (
    `<link rel="manifest" href="${base}/manifest.webmanifest">` +
    `<link rel="apple-touch-icon" href="${touch}">`
  );
}

// O esqueleto de abertura do endereço, gravado em <html data-boot> como a API faz (BootVariants.cs), para o primeiro
// quadro já ter o desenho certo. A fonte é o próprio boot-skeleton.js do build servido (a mesma regra que a API e o
// Angular seguem, conferida em contracts/boot-variants.json): ele roda aqui numa caixa isolada, só para ler a escolha.
async function bootVariant(root, pathname) {
  try {
    const script = await readFile(join(root, 'boot-skeleton.js'), 'utf8');
    let variant = null;
    const document = {
      documentElement: {
        setAttribute: (name, value) => {
          if (name === 'data-boot') variant = value;
        },
      },
      getElementById: () => null,
      addEventListener: () => undefined,
      querySelector: () => null,
    };
    runInNewContext(script, { location: { pathname }, document, setTimeout: () => 0 });
    return variant;
  } catch {
    return null;
  }
}

async function sendPage(root, pathname, req, res, head) {
  const nonce = randomBytes(16).toString('base64');
  const variant = await bootVariant(root, pathname);
  const links = await manifestLinks(root, pathname);
  const html = (await readFile(join(root, 'index.html'), 'utf8'))
    .replaceAll('__CSP_NONCE__', nonce)
    .replace(/<html(?=[\s>])/i, variant ? `<html data-boot="${variant}"` : '<html')
    .replace('<!--uniover:manifest-->', links);
  res.writeHead(200, {
    'content-type': TYPES['.html'],
    ...policyHeaders(req, nonce, html),
    'cache-control': 'no-cache',
  });
  res.end(head ? undefined : html);
}

/**
 * Cria o servidor (sem ligar a porta). `resolveRoot(req)` diz de qual pasta de build a resposta sai (o e2e de
 * atualização troca de versão no meio do teste); `transformSw(body, req)` pode alterar os bytes do `/sw.js`; `beforeApi(req)` pode atrasar as respostas da API;
 * `beforeAsset(req, pathname)` pode atrasar a entrega de um arquivo estático; `beforePage(req, pathname)` pode atrasar a
 * entrega de uma página (o servidor acordando); `api(req, res, pathname)` pode responder no lugar do 404 padrão (devolve `true` quando respondeu).
 */
export function createAppServer({
  resolveRoot,
  transformSw = (body) => body,
  beforeApi = async () => undefined,
  beforeAsset = async () => undefined,
  beforePage = async () => undefined,
  api = async () => false,
  assetCache = 'public, max-age=31536000, immutable',
}) {
  return createServer(async (req, res) => {
    try {
      const root = resolveRoot(req);
      const url = new URL(req.url, 'http://x');
      const pathname = normalize(decodeURIComponent(url.pathname)).split(sep).join('/');
      const head = req.method === 'HEAD';
      // A API simulada aceita qualquer método (a sessão nasce de um POST); o resto do servidor só entrega arquivos.
      if (req.method !== 'GET' && !head && !url.pathname.startsWith('/api/')) {
        res.writeHead(405).end();
        return;
      }
      const ext = extname(pathname);
      if (ext && ext !== '.html') {
        const file = join(root, pathname);
        if (!file.startsWith(root)) throw new Error('fora da raiz');
        await beforeAsset(req, pathname);
        let body = await readFile(file);
        if (pathname === '/sw.js') body = transformSw(body, req);
        const cache = pathname === '/sw.js' ? 'no-cache' : assetCache;
        res.writeHead(200, {
          'content-type': TYPES[ext] ?? 'application/octet-stream',
          'cache-control': cache,
        });
        res.end(head ? undefined : body);
        return;
      }
      if (pathname === '/health/live') {
        res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }).end('ok');
        return;
      }
      if (pathname.startsWith('/api/') || pathname.startsWith('/health')) {
        await beforeApi(req);
        if (await api(req, res, pathname)) return;
        res.writeHead(req.method === 'GET' || head ? 404 : 405).end();
        return;
      }
      // /.well-known é lido por máquinas: o que não existe ali é 404, nunca a página do app (como a API).
      if (pathname.startsWith('/.well-known/')) {
        res.writeHead(404).end();
        return;
      }
      await beforePage(req, pathname);
      await sendPage(root, pathname, req, res, head);
    } catch {
      res.writeHead(404).end();
    }
  });
}
