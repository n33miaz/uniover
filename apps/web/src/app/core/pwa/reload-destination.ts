import { safeNextUrl } from '../auth/next-url';
import { differsOnlyInFragment } from './pwa-update-helpers';
import { HELD_NAVIGATION_RESUME_MS } from './pwa-update-options';
import { withScopeSlash } from './scope-location.strategy';

/** Para onde a recarga vai quando a recuperação nasceu de uma navegação que falhou, e quando isso foi guardado. */
export interface HeldDestination {
  url: string;
  at: number;
}

/** Como a recarga chega ao destino. `replace`: o endereço que entra no histórico antes de recarregar. */
export type ReloadPlan = { how: 'reload'; replace?: string } | { how: 'assign'; url: string };

/** O destino a guardar de uma navegação que falhou: só o endereço do app que também serve de retorno depois de entrar. */
export function holdDestination(
  target: string | undefined,
  now: number,
): HeldDestination | undefined {
  if (!target || safeNextUrl(target, window.origin) === null) return undefined;
  return { url: withScopeSlash(target), at: now };
}

/**
 * Sem destino guardado (ou guardado há mais de `HELD_NAVIGATION_RESUME_MS`), recarrega o endereço atual; se ele for a raiz de um
 * módulo sem a barra final, vai para a forma com barra, que fica dentro do escopo do app instalado.
 */
export function planReload(
  current: string,
  held: HeldDestination | undefined,
  now: number,
): ReloadPlan {
  const resume = held && now - held.at <= HELD_NAVIGATION_RESUME_MS ? held.url : undefined;
  const target = resume ?? withScopeSlash(current);
  // Atribuir um endereço com fragmento sobre a mesma página só rola até ele: nada carrega.
  if (differsOnlyInFragment(current, target)) {
    return target === current ? { how: 'reload' } : { how: 'reload', replace: target };
  }
  return resume || target !== current ? { how: 'assign', url: target } : { how: 'reload' };
}
