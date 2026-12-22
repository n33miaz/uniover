/// <reference lib="webworker" />
import { PrecacheEntry, PrecacheRoute, cleanupOutdatedCaches } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { ExpirationPlugin } from 'workbox-expiration';
import { CacheFirst } from 'workbox-strategies';
import { SCOPED_MODULE_SLUGS } from './app/core/modules/module-slugs';
import { INSTALLER_FILE_PATH } from './app/core/pwa/installer-file';
import { createClaimPolicy } from './app/core/pwa/sw-claim';
import { LIST_CLIENTS_MESSAGE, answerClientsQuery } from './app/core/pwa/sw-clients';
import { NavigationDeps, createNavigationHandler } from './app/core/pwa/sw-navigation';
import { ParallelPrecacheController } from './app/core/pwa/sw-precache';
import { SHELL_QUERY_MESSAGE, answerShellQuery, precachedPaths } from './app/core/pwa/sw-shell';
import { THEME_BAR_COLORS, getStoredTheme } from './app/core/pwa/theme-db';
import { EXERCISE_ART_CACHE } from './app/modules/training/illustrations/illustration-cache';

async function modifyManifestResponse(response: Response): Promise<Response> {
  const theme = (await getStoredTheme()) ?? 'light';
  try {
    const manifest = (await response.clone().json()) as Record<string, unknown>;
    manifest['background_color'] = THEME_BAR_COLORS[theme];
    const headers = new Headers(response.headers);
    headers.delete('content-length');
    if (!headers.has('content-type')) headers.set('content-type', 'application/manifest+json');
    return new Response(JSON.stringify(manifest), {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  } catch {
    return response;
  }
}

declare const self: ServiceWorkerGlobalScope & {
  // O build troca este marcador pela lista de arquivos da casca (com hash de conteúdo).
  __WB_MANIFEST: (PrecacheEntry | string)[];
};

// Atualização controlada: um worker novo espera até o app pedir para não trocar a casca no meio do uso. O pedido
// (SKIP_WAITING) sai do app: toque no aviso, ou a primeira navegação/ida ao segundo plano sem trabalho em curso, com as
// outras abas conferidas. Sem pedido, o worker que espera ativa sozinho quando a última página dele fecha (a próxima
// abertura a frio). O worker só toma as páginas abertas (clients.claim) na primeira instalação ou depois desse pedido,
// nunca por conta própria no meio de uma operação (ver sw-claim.ts). Uma aba ocupada que mesmo assim seja tomada adia a
// própria recarga (PwaUpdateService) e busca na rede os pedaços que faltarem, onde a imagem do servidor guarda os
// arquivos com hash das últimas versões.
const claim = createClaimPolicy();
// A casca deste worker (lida uma vez: o build injeta a lista aqui) e os caminhos dela, para a página saber se é desta versão.
const shell = self.__WB_MANIFEST;
const shellPaths = precachedPaths(shell, self.location.href);
// Guarda a casca na instalação buscando alguns arquivos ao mesmo tempo, não um por vez (ver sw-precache.ts).
const precache = new ParallelPrecacheController();
self.addEventListener('install', () => claim.onInstall(self.registration.active !== null));
self.addEventListener('message', (event) => {
  const type = (event.data as { type?: string } | undefined)?.type;
  // A página pergunta, antes de pedir a troca, quantas janelas do app existem (a lista autoritativa, ver sw-clients.ts).
  if (type === LIST_CLIENTS_MESSAGE) {
    const source = event.source;
    const askerId = source && 'id' in source ? source.id : null;
    event.waitUntil(answerClientsQuery(self, askerId, event.ports[0]));
    return;
  }
  // A página aberta pela rede pergunta, depois que este worker assume, se ele guarda os scripts dela (ver sw-shell.ts).
  if (type === SHELL_QUERY_MESSAGE) {
    answerShellQuery(shellPaths, (event.data as { scripts?: unknown }).scripts, event.ports[0]);
    return;
  }
  if (type !== 'SKIP_WAITING') return;
  claim.onSkipWaitingRequest();
  void self.skipWaiting();
});
self.addEventListener('activate', (event) => {
  if (claim.shouldClaim()) event.waitUntil(self.clients.claim());
});
cleanupOutdatedCaches();

/**
 * Rede primeiro, precache só sem rede (ou com erro do servidor). Para o manifest e os ícones versionados: o navegador
 * relê o manifest do app instalado ao abri-lo e, se o nome ou os ícones mudaram, oferece a atualização do app. Um
 * manifest velho do precache esconderia a mudança até o worker novo assumir; um ícone velho entregue para a URL nova
 * (`?v=` de outro conteúdo) ficaria gravado no app instalado, porque desde o Chrome 144 o ícone só é relido quando a URL
 * muda. `no-cache` revalida o cache HTTP no servidor (ETag) em vez de usar uma cópia guardada.
 */
async function networkFirst(request: Request, pathname: string): Promise<Response> {
  try {
    const response = await fetch(request, { cache: 'no-cache' });
    if (response.ok || response.type === 'opaque') return response;
    return (await precache.matchPrecache(pathname)) ?? response;
  } catch (error) {
    const cached = await precache.matchPrecache(pathname);
    if (cached) return cached;
    throw error;
  }
}

// Registradas antes do precache para vencer a rota padrão do Workbox. O manifest vem da rede (precache sem rede) e ganha
// o `background_color` do tema atual sem alterar o arquivo guardado em cache.
registerRoute(
  ({ url }) => url.origin === self.location.origin && url.pathname.endsWith('.webmanifest'),
  async ({ request, url }) => {
    const response = await networkFirst(request, url.pathname);
    if (!response.ok || response.type === 'opaque') return response;
    return modifyManifestResponse(response);
  },
);

const denylist = [/^\/api(\/|$)/, /^\/health(\/|$)/, /^\/openapi/, INSTALLER_FILE_PATH];

// Abertura pela rede primeiro (a versão mais nova já na entrada), com prazo curto e a página do precache do mesmo escopo
// como reserva (ver sw-navigation.ts). Registrada antes do precache: as páginas `/`, `/tv/`... estão nele, e a rota do
// precache as serviria do cache antes de a navegação chegar aqui. Um roteador por escopo: dentro de /tv/ a página servida offline continua sendo a
// que traz o manifest da TV, senão "Adicionar à Tela de Início" a partir dali instalaria o app da raiz.
const navigation: NavigationDeps = {
  fetch: (request) => fetch(request),
  matchPrecache: (url) => precache.matchPrecache(url),
};
for (const slug of SCOPED_MODULE_SLUGS) {
  registerRoute(
    new NavigationRoute(createNavigationHandler(`/${slug}/`, navigation), {
      allowlist: [new RegExp(`^/${slug}(/|$)`)],
      denylist,
    }),
  );
}
registerRoute(new NavigationRoute(createNavigationHandler('/', navigation), { denylist }));

// Ícones dos manifests e o apple-touch-icon com a versão do conteúdo na URL (`?v=`, scripts/app-icons.mjs). O precache
// guarda o mesmo arquivo sem a versão: serve só sem rede.
registerRoute(
  ({ url }) =>
    url.origin === self.location.origin &&
    url.searchParams.has('v') &&
    url.pathname.endsWith('.png'),
  ({ request, url }) => networkFirst(request, url.pathname),
);

// A casca: JS/CSS/fontes com hash e as páginas `/`, `/tv/`, `/treino/` e `/pc/` (o build as acrescenta; elas vêm
// do servidor, já com o manifest do módulo e o nonce da CSP trocados). O `index.html` cru não entra.
precache.precache(shell);
registerRoute(new PrecacheRoute(precache));

// A API não passa pelo worker: sem rota para `/api/`, ele não responde e o navegador busca direto na rede (nada fica em
// cache). Responder aqui, mesmo só repassando, prendia o worker a cada pedido em aberto, e o fluxo de eventos
// (`EventSource`) fica aberto por minutos: no Chrome o worker novo não assume enquanto o antigo tem pedido em curso, então
// o toque em "Atualizar" estourava o prazo e, com outra aba aberta, a página recarregava na versão antiga, em laço.

// Ilustrações dos exercícios: não entram no precache; ficam em cache na primeira vez que são vistas (ou quando o
// app as aquece com rede). Os arquivos nunca mudam de conteúdo para o mesmo nome, então vale cache primeiro.
registerRoute(
  ({ url }) => url.origin === self.location.origin && url.pathname.startsWith('/exercise-art/'),
  new CacheFirst({
    cacheName: EXERCISE_ART_CACHE,
    plugins: [new ExpirationPlugin({ maxEntries: 400, maxAgeSeconds: 90 * 24 * 60 * 60 })],
  }),
);
