import { InstallResult, PrecacheController } from 'workbox-precaching';
import type { WorkboxPlugin } from 'workbox-core/types';

// O evento `install` do worker, sem trazer os tipos de worker para o app (este arquivo também entra nos testes).
type InstallEvent = Parameters<PrecacheController['install']>[0];

/**
 * Quantos arquivos da casca o worker novo busca ao mesmo tempo na instalação. Seis é o limite de conexões por servidor dos
 * navegadores em HTTP/1.1: a instalação não faz fila consigo mesma nem toma todas as conexões da página.
 */
export const PRECACHE_CONCURRENCY = 6;

/**
 * Roda `task` sobre `items` com no máximo `limit` em curso. Rejeita com a primeira falha e não começa mais nada depois dela
 * (os pedidos já em curso terminam sozinhos), como um laço em sequência que para no primeiro erro.
 */
export async function runLimited<T>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<unknown>,
): Promise<void> {
  let next = 0;
  let failed = false;
  const lane = async (): Promise<void> => {
    while (!failed && next < items.length) {
      const item = items[next++];
      try {
        await task(item);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  const width = Math.min(Math.max(1, Math.floor(limit)), items.length);
  await Promise.all(Array.from({ length: width }, lane));
}

/**
 * O controlador do Workbox instala a casca um arquivo por vez. Com mais de 200 arquivos, o worker novo ficava `installing`
 * por dezenas de segundos no WebKit com a máquina ocupada (uma resposta lenta segurava todos os arquivos atrás dela), e a
 * atualização de todas as janelas abertas esperava por ele. Este mantém as mesmas regras (a estratégia do controlador, as
 * chaves de cache, a integridade e `reload` para as entradas com revisão, que pulam o cache HTTP) com alguns pedidos em
 * curso ao mesmo tempo.
 */
export class ParallelPrecacheController extends PrecacheController {
  constructor(private readonly concurrency = PRECACHE_CONCURRENCY) {
    super();
  }

  override install(event: InstallEvent): Promise<InstallResult> {
    const work = this.installShell(event);
    event.waitUntil(work);
    return work;
  }

  private async installShell(event: InstallEvent): Promise<InstallResult> {
    const updatedURLs: string[] = [];
    const notUpdatedURLs: string[] = [];
    // O mesmo relatório da instalação do Workbox: arquivos gravados agora e arquivos que já estavam no cache.
    const report: WorkboxPlugin = {
      cacheDidUpdate: async ({ request }) => {
        updatedURLs.push(request.url);
      },
      cachedResponseWillBeUsed: async ({ request, cachedResponse }) => {
        if (cachedResponse) notUpdatedURLs.push(request.url);
        return cachedResponse;
      },
    };
    const plugins = this.strategy.plugins;
    plugins.push(report);
    try {
      await runLimited([...this.getURLsToCacheKeys()], this.concurrency, async ([url, cacheKey]) => {
        const request = new Request(url, {
          integrity: this.getIntegrityForCacheKey(cacheKey),
          // O Workbox acrescenta a revisão à chave de cache; a chave de um arquivo com hash é a própria URL.
          cache: cacheKey === url ? 'default' : 'reload',
          credentials: 'same-origin',
        });
        await Promise.all(this.strategy.handleAll({ params: { cacheKey }, request, event }));
      });
    } finally {
      plugins.splice(plugins.indexOf(report), 1);
    }
    return { updatedURLs, notUpdatedURLs };
  }
}
