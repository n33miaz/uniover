/**
 * Chave do `localStorage` que devolve, neste aparelho, a regra antiga do aviso: a faixa "Nova versão disponível" com o botão,
 * a troca automática só com uma janela e sem trocar na chegada. Serve para diagnóstico e para os testes do caminho do toque;
 * ninguém a liga pelo app.
 */
export const UPDATE_TAP_NOTICE_KEY = 'uniover.update.tap-notice';

export function tapNoticeRequested(): boolean {
  try {
    return globalThis.localStorage?.getItem(UPDATE_TAP_NOTICE_KEY) === '1';
  } catch {
    return false;
  }
}

/** Por que o diálogo do toque abre: trabalho não salvo nesta aba, ou em outra aba aberta. */
export type UpdateConfirmation = 'mine' | 'other-tab';

/** Caches que a limpeza nunca apaga: o precache (a casca atual, para funcionar offline) e a arte dos exercícios. */
export function isProtectedCache(name: string): boolean {
  return name.startsWith('workbox-precache') || name === 'exercise-art';
}

// O `sessionStorage` pode faltar ou lançar (modo privado, armazenamento bloqueado): tudo aqui degrada para "sem marca".
export function readStamp(win: Window, key: string): number | null {
  try {
    const value = Number(win.sessionStorage.getItem(key));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

export function writeStamp(win: Window, key: string): void {
  try {
    win.sessionStorage.setItem(key, String(Date.now()));
  } catch {
    // Sem armazenamento a guarda não se lembra; o prazo e o `reloading` ainda limitam a recarga da própria página.
  }
}

export function removeKey(win: Window, key: string): void {
  try {
    win.sessionStorage.removeItem(key);
  } catch {
    // Nada a limpar.
  }
}

export function guardActive(win: Window, key: string, windowMs: number): boolean {
  const at = readStamp(win, key);
  return at !== null && Date.now() - at < windowMs;
}

/** `target` tem fragmento e, fora dele, é o mesmo endereço de `current`. */
export function differsOnlyInFragment(current: string, target: string): boolean {
  if (!target.includes('#')) return false;
  const page = (address: string): string => {
    const url = new URL(address, 'http://page.invalid');
    return `${url.pathname}${url.search}`;
  };
  return page(current) === page(target);
}
