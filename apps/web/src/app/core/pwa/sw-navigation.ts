/**
 * Abertura do app pelo service worker: rede primeiro, com prazo curto, e a página do precache do mesmo escopo como reserva.
 *
 * Servir a página do precache logo de cara abria o app na versão antiga depois de um deploy (e ela trocava só depois, com
 * outra recarga). Agora a página vem do servidor, que já a entrega com o manifest do módulo e o nonce da CSP trocados; os
 * arquivos com hash dela que o worker antigo não guarda vêm da rede (o precache só responde pelo que tem). Sem rede, com o
 * servidor lento (acordando), com erro do servidor, com redirecionamento ou com algo que não é HTML, abre a página guardada.
 * Uma página que chega depois do prazo fica um instante na memória do worker e vale para a próxima abertura do mesmo endereço:
 * é a recarga que o app pede quando vê que abriu uma página velha (`PwaUpdateService.reloadIfPageIsOld`).
 * A resposta da rede nunca é gravada: o precache continua sendo a casca do worker no comando, inteira, para abrir offline.
 */

/**
 * Quanto a abertura espera a página da rede antes de usar a do precache (o servidor pode estar acordando). O servidor
 * acordado entrega a página em 0,2 a 0,75 s; acima disso a espera só atrasa quem encontra o servidor dormindo.
 */
export const NAVIGATION_NETWORK_TIMEOUT_MS = 1_000;

/** Quanto uma página que chegou depois do prazo vale para a próxima abertura do mesmo endereço. */
const LATE_PAGE_MAX_AGE_MS = 30_000;
/** Quanto o worker fica de pé à espera de uma página atrasada. */
const LATE_PAGE_WAIT_MS = 10_000;

/** O que o handler usa do worker (o de verdade e um substituto nos testes). */
export interface NavigationDeps {
  fetch(request: Request): Promise<Response>;
  /** A página guardada no precache para o endereço (`/`, `/tv/`...), ou `undefined` se ela não está lá. */
  matchPrecache(url: string): Promise<Response | undefined>;
}

/** Só uma página HTML de verdade substitui a guardada: 2xx, sem redirecionamento, com `content-type` de HTML. */
export function isFreshPage(response: Response): boolean {
  if (response.type === 'opaqueredirect' || response.redirected) return false;
  if (response.status < 200 || response.status > 299) return false;
  return /^text\/html(\s*;|$)/i.test(response.headers.get('content-type') ?? '');
}

/**
 * Handler de navegação para um escopo: `fallbackUrl` é a página do precache que abre o escopo (a raiz ou a do módulo, com o
 * manifest dele). `timeoutMs` é o prazo da rede; passado ele, abre a página que chegou atrasada na abertura anterior (uma vez
 * só) ou a guardada. Sem página guardada (precache ainda incompleto), espera a rede inteira e devolve o que ela der.
 */
export function createNavigationHandler(
  fallbackUrl: string,
  deps: NavigationDeps,
  timeoutMs: number = NAVIGATION_NETWORK_TIMEOUT_MS,
): (options: {
  request: Request;
  event?: { waitUntil(work: Promise<unknown>): void };
}) => Promise<Response> {
  let latePage: { url: string; response: Response; at: number } | undefined;
  return async ({ request, event }) => {
    // A rejeição vira `undefined` aqui, para a resposta tardia (depois do prazo) nunca virar erro sem dono.
    const network = deps.fetch(request).then(
      (response) => response,
      () => undefined,
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), Math.max(0, timeoutMs));
    });
    const first = await Promise.race([network, late]);
    clearTimeout(timer);
    const fresh = first === 'late' ? undefined : first;
    if (fresh && isFreshPage(fresh)) {
      latePage = undefined;
      return fresh;
    }
    if (first === 'late') {
      const ready = latePage;
      latePage = undefined;
      if (ready?.url === request.url && Date.now() - ready.at < LATE_PAGE_MAX_AGE_MS)
        return ready.response;
    }
    const cached = await deps.matchPrecache(fallbackUrl).catch(() => undefined);
    if (cached) {
      if (first === 'late') {
        const keep = network.then((response) => {
          if (response && isFreshPage(response))
            latePage = { url: request.url, response, at: Date.now() };
        });
        const limit = new Promise<void>((resolve) => setTimeout(resolve, LATE_PAGE_WAIT_MS));
        event?.waitUntil(Promise.race([keep, limit]));
      }
      return cached;
    }
    const settled = first === 'late' ? await network : fresh;
    return settled ?? Response.error();
  };
}
