import { InjectionToken } from '@angular/core';

/** De quanto em quanto o navegador grava os cookies no disco (Chromium, `SQLitePersistentCookieStore`: 30 s). */
export const COOKIE_WRITE_DELAY_MS = 30_000;

/**
 * Por quanto tempo, depois de uma resposta que trocou o cookie, o fim da renovação ainda não é certo: um app morto, uma
 * queda ou falta de energia antes da gravação traz o cookie anterior de volta.
 */
export const COOKIE_UNCERTAIN_MS = 2 * COOKIE_WRITE_DELAY_MS;

/**
 * Marca "não sei se o cookie que este navegador guarda é o que vale". Fica no `localStorage` (sobrevive à página que o
 * iPhone descarta e vale para todas as abas): quem encontra a marca não faz o refresh comum com um cookie que pode já ter
 * girado, e sim a recuperação (desafio, prova, refresh). Dois casos:
 * - em voo: um pedido saiu e a resposta não chegou. Não vence sozinha;
 * - recente: a resposta chegou, mas o navegador pode não ter gravado o cookie. Vence em `COOKIE_UNCERTAIN_MS`.
 * - a provar: o cookie não serve (sumiu ou ficou velho) e a prova da chave do aparelho não teve resposta. A próxima
 *   renovação começa por ela, sem gastar mais um dos pedidos de prova que a API dá antes de encerrar a sessão.
 * Não guarda segredo nenhum.
 */
export interface RefreshMarker {
  /** Em voo ou recente: a próxima renovação é uma recuperação. */
  isSet(): boolean;
  /** Em voo: a resposta de um pedido ficou sem chegar. */
  isPending(): boolean;
  /** A prova da chave do aparelho ficou sem resposta: a próxima renovação começa por ela. */
  isProving(): boolean;
  /** Este navegador já abriu ou renovou uma sessão que ninguém encerrou: não é um visitante. */
  hasHistory(): boolean;
  /** A prova da chave do aparelho vai sair. */
  prove(): void;
  /** Um pedido que troca o cookie vai sair. */
  set(): void;
  /** A resposta chegou com um cookie novo. */
  settle(): void;
  /** O servidor encerrou a sessão: não há o que recuperar. */
  clear(): void;
}

const KEY = 'uniover.refresh-in-flight';
/** Qualquer outro valor (inclusive o `1` das versões anteriores) é "em voo". */
const IN_FLIGHT = '1';
const PROVING = 'proving';
const SETTLED = /^settled:(\d+)$/;

export const REFRESH_MARKER = new InjectionToken<RefreshMarker>('REFRESH_MARKER', {
  providedIn: 'root',
  factory: () => new StorageRefreshMarker(),
});

export class StorageRefreshMarker implements RefreshMarker {
  // Sem armazenamento (modo privado, bloqueado) a marca vive só na memória da página: vale enquanto ela existir.
  private memory: string | null = null;

  isSet(): boolean {
    return this.values().some((value) => {
      const at = SETTLED.exec(value)?.[1];
      // Um instante no futuro (o relógio voltou) conta como recente; a próxima resposta grava o instante certo.
      return at === undefined || Date.now() - Number(at) < COOKIE_UNCERTAIN_MS;
    });
  }

  isPending(): boolean {
    return this.values().some((value) => !SETTLED.test(value));
  }

  isProving(): boolean {
    return this.values().includes(PROVING);
  }

  hasHistory(): boolean {
    return this.values().length > 0;
  }

  prove(): void {
    this.write(PROVING);
  }

  set(): void {
    this.write(IN_FLIGHT);
  }

  settle(): void {
    this.write(`settled:${Date.now()}`);
  }

  clear(): void {
    this.memory = null;
    try {
      globalThis.localStorage.removeItem(KEY);
    } catch {
      // nada a limpar
    }
  }

  private write(value: string): void {
    this.memory = value;
    try {
      globalThis.localStorage.setItem(KEY, value);
    } catch {
      // sem armazenamento: fica na memória
    }
  }

  private values(): string[] {
    let stored: string | null = null;
    try {
      stored = globalThis.localStorage.getItem(KEY);
    } catch {
      // bloqueado: só a memória
    }
    return [stored, this.memory].filter((value) => value !== null);
  }
}
