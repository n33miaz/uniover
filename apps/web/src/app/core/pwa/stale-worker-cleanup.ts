/**
 * What a worker swap throws away: the runtime caches and, as a last resort, the old worker with its precache. Stateless; the
 * owner of the registration provides the time limit and forgets the registration when it is dropped.
 */
import { isProtectedCache } from './pwa-update-helpers';
import { UPDATE_CACHE_CLEAR_TIMEOUT_MS } from './pwa-update-options';

/** Settles with the promise or, past `ms`, with `undefined`. */
export type TimeLimit = <T>(promise: Promise<T>, ms: number) => Promise<T | undefined>;

export type StaleWorkerOutcome = 'dropped' | 'nothing-newer' | 'kept';

/**
 * Apaga os caches de execução que podem guardar conteúdo velho. O precache (a casca nova, que o worker que acabou de
 * assumir acabou de montar) e a arte dos exercícios ficam, para o uso offline não se perder.
 */
export async function clearRuntimeCaches(win: Window | null, limit: TimeLimit): Promise<void> {
  await deleteCaches(win, limit, (name) => !isProtectedCache(name));
}

/** Apaga os caches que o filtro aceita, com prazo: a limpeza nunca segura a recarga e nunca lança. */
async function deleteCaches(
  win: Window | null,
  limit: TimeLimit,
  matches: (name: string) => boolean,
): Promise<void> {
  const storage = win?.caches;
  if (!storage) return;
  const clear = async () => {
    const names = await storage.keys();
    await Promise.all(names.filter(matches).map((name) => storage.delete(name)));
  };
  await limit(clear(), UPDATE_CACHE_CLEAR_TIMEOUT_MS);
}

/**
 * Desfaz o worker que não largou a página, mas só com a rede de pé: sem rede o app precisa do worker (e do precache)
 * para abrir, então ali a recarga segue sob o worker antigo. A sonda usa `/health/`, que o worker não intercepta, para
 * saber se a rede responde de verdade. Só desregistrar não basta: o registro continua valendo para esta página até ela
 * fechar e a recarga ainda seria servida do precache antigo; sem o precache o worker busca a página na rede, e a
 * página nova registra o worker de novo (que remonta o precache).
 *
 * Devolve o que aconteceu: `dropped` (registro e precache desfeitos, a recarga vem da rede), `nothing-newer` (não há
 * worker mais novo, o atual é o certo) ou `kept` (há um mais novo, mas o antigo ficou: uma recarga devolveria a casca antiga).
 * `stillWanted` é conferido logo antes de desfazer o registro, na mesma tarefa: se não vale mais, nada é desfeito (`kept`).
 */
export async function dropStaleWorker(
  win: Window | null,
  registration: ServiceWorkerRegistration | undefined,
  limit: TimeLimit,
  forgetRegistration: () => void,
  stillWanted: () => boolean = () => true,
): Promise<StaleWorkerOutcome> {
  if (!win || !registration) return 'nothing-newer';
  if (typeof win.fetch !== 'function') return 'kept';
  try {
    // Sem nenhum worker mais novo (esperando, instalando ou achado agora) não há o que desfazer: o worker atual é o certo e
    // o precache dele é o que abre o app sem rede.
    if (!(await newerWorkerExists(registration, limit))) return 'nothing-newer';
    const reachable = await limit(
      win
        .fetch('/health/version', { cache: 'no-store', credentials: 'same-origin' })
        .then((response) => response.ok)
        .catch(() => false),
      UPDATE_CACHE_CLEAR_TIMEOUT_MS,
    );
    if (!reachable || !stillWanted()) return 'kept';
    await limit(registration.unregister(), UPDATE_CACHE_CLEAR_TIMEOUT_MS);
    // Sem registro, `checkForUpdate` registra de novo (a recarga que segue também o faz).
    forgetRegistration();
    await deleteCaches(win, limit, (name) => name.startsWith('workbox-precache'));
    return 'dropped';
  } catch {
    return 'kept';
  }
}

/** Sem desfazer nada: há um worker mais novo esperando ou instalando (que a recarga não ativaria)? */
export function pendingWorkerOutcome(
  registration: ServiceWorkerRegistration | undefined,
): 'kept' | 'nothing-newer' {
  return registration && (registration.waiting || registration.installing)
    ? 'kept'
    : 'nothing-newer';
}

/** Há um worker esperando ou instalando, ou uma busca nova (`update()`) acabou de achar um. */
async function newerWorkerExists(
  registration: ServiceWorkerRegistration,
  limit: TimeLimit,
): Promise<boolean> {
  if (registration.waiting || registration.installing) return true;
  await limit(
    registration.update().catch(() => undefined),
    UPDATE_CACHE_CLEAR_TIMEOUT_MS,
  );
  return Boolean(registration.waiting || registration.installing);
}
