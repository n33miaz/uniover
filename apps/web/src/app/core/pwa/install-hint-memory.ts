import { ScopedModuleSlug } from '../modules/module-slugs';
import { InstallHintAnswer } from '../modules/preferences-api';

/** Escopo de um app instalável: a raiz (`root`) ou um módulo com manifest próprio. */
export type InstallScope = 'root' | ScopedModuleSlug;

/**
 * Chave da memória da dica da raiz neste aparelho. A versão no nome deixa trocar o formato sem ler lixo antigo. Era a
 * única chave por origem; ficou como a da raiz e cada módulo ganhou a sua (`installHintKey`): o que a pessoa disse
 * do UniOver geral (instalado, "nunca") não vale para o Treino nem para a TV, que são outros apps.
 */
export const INSTALL_HINT_KEY = 'uniover.install-hint.v1';

/** Prefixo da memória por conta: o que uma conta respondeu nunca é lido nem enviado por outra neste aparelho. */
const ACCOUNT_KEY_PREFIX = 'uniover.install-hint.v2';

/**
 * Chave da memória de um escopo. Sem conta (antes de a sessão ser confirmada, e o que versões antigas gravaram) é a do
 * aparelho: a antiga para a raiz, `<antiga>.<módulo>` para cada módulo. Com conta, `uniover.install-hint.v2.<conta>.<app>`.
 */
export function installHintKey(scope: InstallScope, accountId: string | null = null): string {
  if (accountId !== null) return `${ACCOUNT_KEY_PREFIX}.${encodeURIComponent(accountId)}.${scope}`;
  return scope === 'root' ? INSTALL_HINT_KEY : `${INSTALL_HINT_KEY}.${scope}`;
}

/**
 * Marca (no aparelho) que as chaves do aparelho (`v1`) já foram entregues a uma conta: só a primeira conta que se confirma as
 * herda, uma vez. As chaves `v1` ficam onde estão, para um pacote antigo (ou um recuo de versão) ainda achar a memória.
 */
const ADOPTED_KEY = 'uniover.install-hint.v2.adopted';

/** Um "Agora não" no futuro (relógio errado) travaria a dica por muito tempo: passando de agora + 1 dia, não vale. */
const MAX_CLOCK_SKEW_MS = 24 * 60 * 60 * 1000;

export function sane(dismissedAt: unknown, now: number = Date.now()): number | undefined {
  return typeof dismissedAt === 'number' &&
    Number.isFinite(dismissedAt) &&
    dismissedAt <= now + MAX_CLOCK_SKEW_MS
    ? dismissedAt
    : undefined;
}

export interface HintMemory {
  /** Instante (ms desde 1970) do último "Agora não". */
  readonly dismissedAt?: number;
  /** "Não mostrar de novo": a folha nunca mais abre sozinha. */
  readonly never?: boolean;
  /** A pessoa confirmou que já instalou ou aceitou o pedido nativo neste aparelho. */
  readonly installed?: boolean;
}

export function readMemory(scope: InstallScope, accountId: string | null): HintMemory {
  try {
    const raw = globalThis.localStorage?.getItem(installHintKey(scope, accountId));
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return {};
    const { dismissedAt, never, installed } = parsed as Record<string, unknown>;
    return {
      dismissedAt: sane(dismissedAt),
      never: never === true ? true : undefined,
      installed: installed === true ? true : undefined,
    };
  } catch {
    return {};
  }
}

/** Junta duas respostas sem nunca desfazer uma: "instalado" e "nunca" só viram verdadeiros e vale o "Agora não" mais novo. */
export function mergeMemory(a: HintMemory, b: HintMemory): HintMemory {
  const dismissedAt =
    a.dismissedAt === undefined || b.dismissedAt === undefined
      ? (a.dismissedAt ?? b.dismissedAt)
      : Math.max(a.dismissedAt, b.dismissedAt);
  return {
    dismissedAt,
    never: a.never || b.never ? true : undefined,
    installed: a.installed || b.installed ? true : undefined,
  };
}

export function sameMemory(a: HintMemory, b: HintMemory): boolean {
  return a.dismissedAt === b.dismissedAt && !a.never === !b.never && !a.installed === !b.installed;
}

/**
 * O que a conta sabe de um app: só "Agora não" e "nunca". Se o app está instalado é um fato do aparelho: nunca vem da
 * conta (um `installed` que chegue é ignorado) e nunca vai para ela.
 */
export function readRemoteMemory(answer: InstallHintAnswer | undefined): HintMemory {
  return {
    dismissedAt: sane(answer?.dismissedAt),
    never: answer?.never === true ? true : undefined,
  };
}

/** A parte da memória que a conta guarda (sem "instalado"). */
export function accountPart(memory: HintMemory): HintMemory {
  return { dismissedAt: memory.dismissedAt, never: memory.never };
}

export function sameAccountPart(a: HintMemory, b: HintMemory): boolean {
  return a.dismissedAt === b.dismissedAt && !a.never === !b.never;
}

export function readAdopter(): string | null {
  try {
    return globalThis.localStorage?.getItem(ADOPTED_KEY) ?? null;
  } catch {
    return null;
  }
}

export function markAdopter(accountId: string): void {
  try {
    globalThis.localStorage?.setItem(ADOPTED_KEY, accountId);
  } catch {
    // Sem armazenamento: nada se grava, e a herança acontece de novo na próxima carga (só vale para a primeira conta).
  }
}

export function writeMemory(
  scope: InstallScope,
  memory: HintMemory,
  accountId: string | null,
): void {
  try {
    const clean = { ...memory, dismissedAt: sane(memory.dismissedAt) };
    globalThis.localStorage?.setItem(installHintKey(scope, accountId), JSON.stringify(clean));
  } catch {
    // Sem armazenamento (modo privado, dados bloqueados): a memória vale só até recarregar a página.
  }
}
