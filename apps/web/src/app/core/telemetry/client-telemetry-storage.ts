import type { TelemetryEvent } from './client-telemetry';

/** A fila é de uma conta só: cada conta tem a sua chave (a sem conta, de antes, só se descarta). */
const STORAGE_KEY = 'uniover.telemetry.queue';
/** A última conta que usou esta fila: sobrevive ao logout para limpar a fila se outra entrar depois de recarregar. */
const LAST_ACCOUNT_KEY = 'uniover.telemetry.last-account';

/** Um registro na fila, marcado com a conta que o criou (a marca nunca sai do aparelho). */
export interface QueuedEvent {
  readonly account: string;
  readonly event: TelemetryEvent;
}

function storageKey(account: string): string {
  return `${STORAGE_KEY}.${encodeURIComponent(account)}`;
}

/**
 * O lado do aparelho da fila de telemetria: lê, grava e apaga as filas e a marca da última conta em `localStorage`. Não guarda
 * estado nem decide de quem é a fila (isso é do `ClientTelemetry`), e nunca lança: armazenamento bloqueado conta como vazio.
 */
export class ClientTelemetryStorage {
  constructor(private readonly doc: Document) {}

  forgetQueues(): void {
    try {
      const storage = this.doc.defaultView?.localStorage;
      if (!storage) return;
      const obsolete: string[] = [];
      for (let index = 0; index < storage.length; index++) {
        const key = storage.key(index);
        if (key?.startsWith(`${STORAGE_KEY}.`)) obsolete.push(key);
      }
      for (const key of obsolete) storage.removeItem(key);
    } catch {
      // Armazenamento bloqueado: não há o que apagar.
    }
  }

  lastAccount(): string | null {
    try {
      const account = this.doc.defaultView?.localStorage.getItem(LAST_ACCOUNT_KEY);
      return account && account.length > 0 ? account : null;
    } catch {
      return null;
    }
  }

  rememberAccount(account: string): void {
    try {
      this.doc.defaultView?.localStorage.setItem(LAST_ACCOUNT_KEY, account);
    } catch {
      // Armazenamento bloqueado: a proteção desta instância ainda vale na memória.
    }
  }

  /** A chave sem conta, de antes, não diz de quem são os registros: ninguém a lê, e ela se apaga. */
  removeLegacyQueue(): void {
    try {
      this.doc.defaultView?.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Armazenamento bloqueado: não há o que apagar.
    }
  }

  load(account: string, max: number): QueuedEvent[] {
    try {
      const raw = this.doc.defaultView?.localStorage.getItem(storageKey(account));
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(parsed)) return [];
      // Só o que é desta conta e tem a forma de um registro: o armazenamento pode ter sido mexido.
      return parsed
        .filter((item): item is QueuedEvent => this.looksValid(item) && item.account === account)
        .slice(-max);
    } catch {
      return [];
    }
  }

  /** O que veio do armazenamento pode ter sido mexido: só segue adiante o que tem a forma de um registro. */
  private looksValid(item: unknown): item is QueuedEvent {
    if (!item || typeof item !== 'object') return false;
    const queued = item as Partial<QueuedEvent>;
    const event = queued.event as Partial<TelemetryEvent> | undefined;
    return (
      typeof queued.account === 'string' &&
      !!event &&
      typeof event.id === 'string' &&
      typeof event.at === 'string' &&
      typeof event.kind === 'string'
    );
  }

  save(account: string, queue: readonly QueuedEvent[]): void {
    try {
      this.doc.defaultView?.localStorage.setItem(storageKey(account), JSON.stringify(queue));
    } catch {
      // Armazenamento bloqueado ou cheio: a fila fica só na memória.
    }
  }
}
