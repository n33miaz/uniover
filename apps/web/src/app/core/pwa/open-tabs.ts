import { askWorkerForOtherWindows } from './ask-worker-windows';
import { TAB_LOCK_NAME, UPDATE_CACHE_CLEAR_TIMEOUT_MS } from './pwa-update-options';
import { type TimeLimit } from './stale-worker-cleanup';
import { askOtherTabsInUse } from './tab-busy';

/**
 * Outra janela do app tem trabalho em curso ou está em uso? Quantas existem vem do worker que vai ser ativado (enxerga até a
 * janela de uma versão anterior, que não segura o bloqueio de abas) e do bloqueio; a conta serve só para não esperar o prazo
 * inteiro quando todas já disseram "livre" e, sem outra janela, para nem perguntar.
 */
export async function otherWindowInUse(
  win: Window,
  waiting: ServiceWorker,
  limit: TimeLimit,
): Promise<boolean> {
  const windows = await askWorkerForOtherWindows(win, waiting);
  const locks = await otherTabCount(win, limit);
  const expected = Math.max(windows ?? 0, locks ?? 0);
  const alone = (windows !== null || locks !== null) && expected === 0;
  return !alone && (await askOtherTabsInUse(win, expected));
}

/**
 * Procura outra aba do app aberta, pelo bloqueio compartilhado que cada aba segura enquanto vive (`holdTabLock`). Sem Web Locks,
 * ou sem resposta, não dá para garantir que não há outra: conta como "pode haver".
 */
export async function otherTabsMayBeOpen(win: Window | null, limit: TimeLimit): Promise<boolean> {
  const others = await otherTabCount(win, limit);
  return others === null || others > 0;
}

/** Quantas outras abas do app estão abertas (pelo bloqueio compartilhado), ou `null` se não dá para contar. */
async function otherTabCount(win: Window | null, limit: TimeLimit): Promise<number | null> {
  const locks = win?.navigator.locks;
  if (!locks || typeof locks.query !== 'function') return null;
  try {
    const snapshot = await limit(locks.query(), UPDATE_CACHE_CLEAR_TIMEOUT_MS);
    if (!snapshot) return null;
    const held = (snapshot.held ?? []).filter((lock) => lock.name === TAB_LOCK_NAME).length;
    return Math.max(0, held - 1);
  } catch {
    return null;
  }
}

/** Cada aba segura este bloqueio compartilhado pelo tempo em que vive: é o jeito de contar as abas abertas. */
export function holdTabLock(win: Window): void {
  const locks = win.navigator.locks;
  if (!locks || typeof locks.request !== 'function') return;
  let release: (() => void) | undefined;
  const acquire = () =>
    locks
      .request(
        TAB_LOCK_NAME,
        { mode: 'shared' },
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      )
      .catch(() => undefined);
  void acquire();
  // Uma página que segura um bloqueio pode ficar de fora do cache de voltar/avançar: larga ao sair e pega de novo se voltar.
  win.addEventListener('pagehide', () => {
    release?.();
    release = undefined;
  });
  win.addEventListener('pageshow', (event) => {
    if ((event as PageTransitionEvent).persisted && release === undefined) void acquire();
  });
}
