import { DestroyRef, Injectable, Injector, inject } from '@angular/core';
import { canUseModule } from '../auth/guest-home';
import { isValidAccountId } from './account-id';
import { THEME_PREFERENCE_KEY } from './appearance.service';
import { DB_CLOSE_GRACE_MS } from './db-close';
import { AccountRole, SessionState } from './session-state';

/** O que existe só neste aparelho, sem cópia no servidor. */
type OnlyHereKind = 'photos' | 'assessments' | 'videos';

/** Quanto se perderia ao apagar, por tipo. */
export type LossCounts = Readonly<Record<OnlyHereKind | 'unsent', number>>;

interface AccountDatabase {
  /** O nome sem a conta: o banco de uma conta é `<base>-<id>` (ver `accountDatabaseName`). */
  readonly base: string;
  /** A tabela em que cada linha é uma alteração que o servidor ainda não recebeu, nos bancos que têm fila de envio. */
  readonly unsentTable?: string;
  /** As tabelas que nunca vão para o servidor. As imagens de uma avaliação saem com ela e não contam à parte. */
  readonly onlyHere?: Readonly<Partial<Record<OnlyHereKind, string>>>;
}

/**
 * Todo banco local que leva o id da conta no nome. É a única lista: um uso novo de `accountDatabaseName` que não esteja aqui
 * derruba o teste. Só os nomes, sem importar os módulos donos, para nada deles entrar no pacote inicial.
 */
export const ACCOUNT_DATABASES: readonly AccountDatabase[] = [
  { base: 'uniover-offline', unsentTable: 'outbox' },
  {
    base: 'uniover-training',
    onlyHere: { photos: 'photos', assessments: 'physicalAssessments' },
  },
  { base: 'uniover-shopping', unsentTable: 'operations' },
  { base: 'uniover-videos', onlyHere: { videos: 'items' } },
];

/** Como a escolha "apagar os dados deste aparelho" começa em cada papel. */
export const ERASE_BY_DEFAULT: Readonly<Record<AccountRole, boolean>> = {
  guest: true,
  owner: false,
};

/** Os nomes dos bancos que ainda faltam apagar neste navegador (só os nomes, numa lista JSON). */
// A chave sem `-v2` nunca é lida: a pessoa pode ter entrado de novo e gravado dados novos depois daquela marca.
export const ERASE_MARK_KEY = 'uniover.device-data.erase-v2';

/** Quanto se espera por um banco que outra aba segura aberto, e pelo envio em curso antes de sair. */
const WAIT_MS = 3_000;

const namesOf = (accountId: string): string[] =>
  ACCOUNT_DATABASES.map(({ base }) => `${base}-${accountId}`);

/** A conta de um banco da lista, ou `null` se o nome não é de um deles (nada fora da lista é apagado). */
function accountOf(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  for (const { base } of ACCOUNT_DATABASES) {
    const id = name.startsWith(`${base}-`) ? name.slice(base.length + 1) : null;
    if (isValidAccountId(id)) return id;
  }
  return null;
}

/**
 * O que este aparelho guarda de UMA conta: os bancos de `ACCOUNT_DATABASES` e as chaves do `localStorage` com o id dela no
 * nome. Só o "Sair" com a escolha de apagar chama `prepare` e `erase`; sessão vencida, revogada ou pausada nunca passa aqui.
 * Ficam de fora os dados das outras contas, os bancos antigos (sem conta no nome), o tema e os arquivos do app.
 *
 * A marca é gravada antes de começar e só sai quando tudo foi apagado: página fechada no meio ou banco preso por outra aba
 * terminam na próxima abertura (`resume`). Quem entra de novo na conta tira os bancos dela da marca.
 */
@Injectable({ providedIn: 'root' })
export class DeviceData {
  private readonly session = inject(SessionState);
  private readonly injector = inject(Injector);
  private readonly closeGrace = inject(DB_CLOSE_GRACE_MS);
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  /** A marca quando o navegador não deixa gravar: vale enquanto a página existir. */
  private memory: readonly string[] = [];

  constructor() {
    inject(DestroyRef).onDestroy(() => this.timers.forEach((timer) => clearTimeout(timer)));
  }

  /**
   * O que se perderia ao apagar: as alterações que o servidor ainda não recebeu e o que nunca vai para ele. `null` se algum
   * banco não deu para ler: pode haver dados. Os vídeos só contam para quem abre o módulo: o convidado não os vê mais.
   */
  async lossCounts(accountId: string): Promise<LossCounts | null> {
    const total = { photos: 0, assessments: 0, videos: 0, unsent: 0 };
    const seesVideos = canUseModule(this.session.role(), this.session.knownPermissions(), 'videos');
    try {
      const { default: Dexie } = await import('dexie');
      const reads = ACCOUNT_DATABASES.map(async ({ base, unsentTable, onlyHere = {} }) => {
        // Sem esquema declarado: lê o banco como ele está e não cria o que não existe.
        const db = new Dexie(`${base}-${accountId}`);
        try {
          await db.open();
          if (unsentTable !== undefined) {
            const unsent = await db.table(unsentTable).count();
            total.unsent += unsent;
          }
          for (const [kind, table] of Object.entries(onlyHere) as [OnlyHereKind, string][]) {
            if (kind === 'videos' && !seesVideos) continue;
            // Banco de uma versão anterior à tabela: não há nada dela para perder.
            if (!db.tables.some(({ name }) => name === table)) continue;
            total[kind] = await db
              .table<{ hidden?: boolean }>(table)
              .filter((row) => row.hidden !== true) // foto que a pessoa já apagou (ver `LocalPhoto`)
              .count();
          }
        } catch (error) {
          if (!(error instanceof Error && error.name === 'NoSuchDatabaseError')) throw error;
        } finally {
          db.close();
        }
      });
      await Promise.all(reads);
      return total;
    } catch {
      return null;
    }
  }

  /** Antes de a sessão acabar: anota o que vai ser apagado e para o motor de envio da conta. */
  async prepare(accountId: string): Promise<void> {
    this.write([...new Set([...this.read(), ...namesOf(accountId)])]);
    await Promise.race([this.stopSending(accountId), this.wait(WAIT_MS)]);
  }

  /** Os dados desta conta estão marcados para apagar? */
  isErasing(accountId: string): boolean {
    return this.read().some((name) => accountOf(name) === accountId);
  }

  /**
   * Depois de a sessão acabar: apaga o que `prepare` anotou. Cada banco ainda aberto se fecha sozinho quando o navegador avisa
   * (o Dexie faz isso), mas uma leitura que estava no meio pode recriá-lo vazio: por isso uma segunda passada, depois da
   * folga em que cada tela fecha o seu, é que tira a marca.
   */
  async erase(accountId: string): Promise<void> {
    await this.sweep(accountId);
    void this.wait(this.closeGrace * 2).then(() => this.settle(accountId));
  }

  /** Ao abrir o app e ao entrar: termina o que ficou marcado, menos o da conta em uso, que volta a valer. */
  async resume(): Promise<void> {
    const accounts = new Set(this.read().map(accountOf));
    await Promise.all([...accounts].map((id) => (id === null ? undefined : this.settle(id))));
  }

  private async settle(accountId: string): Promise<void> {
    const done =
      this.session.accountId() === accountId ? namesOf(accountId) : await this.sweep(accountId);
    this.write(this.read().filter((name) => !done.includes(name)));
  }

  /** Apaga as chaves da conta e os bancos dela que estão na marca; devolve os bancos que saíram. */
  private async sweep(accountId: string): Promise<string[]> {
    const names = this.read().filter((name) => accountOf(name) === accountId);
    if (names.length === 0) return [];
    this.removeKeys(accountId);
    const erased = await Promise.all(names.map((name) => this.removeDatabase(name)));
    return names.filter((_, index) => erased[index]);
  }

  private removeDatabase(name: string): Promise<boolean> {
    const removed = new Promise<boolean>((resolve) => {
      try {
        const request = globalThis.indexedDB.deleteDatabase(name);
        request.onsuccess = () => resolve(true);
        request.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
    return Promise.race([removed, this.wait(WAIT_MS).then(() => false)]);
  }

  private removeKeys(accountId: string): void {
    try {
      const storage = globalThis.localStorage;
      const own = Array.from({ length: storage.length }, (_, index) => storage.key(index) ?? '')
        .filter((key) => key.startsWith('uniover.') && !key.startsWith(THEME_PREFERENCE_KEY))
        .filter((key) => key.split('.').includes(accountId));
      for (const key of own) storage.removeItem(key);
    } catch {
      // Armazenamento bloqueado: não há chave nenhuma guardada.
    }
  }

  private async stopSending(accountId: string): Promise<void> {
    try {
      const { QueueScopes } = await import('../offline-queue/queue-scopes');
      const queue = this.injector.get(QueueScopes).active();
      if (queue?.accountId === accountId) await queue.engine.stop();
    } catch {
      // Sem o motor carregado não há envio em curso.
    }
  }

  private wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        resolve();
      }, ms);
      this.timers.add(timer);
    });
  }

  private read(): readonly string[] {
    try {
      const stored: unknown = JSON.parse(globalThis.localStorage.getItem(ERASE_MARK_KEY) ?? '[]');
      const names = Array.isArray(stored) ? (stored as unknown[]) : [];
      return [...this.memory, ...names].filter((name): name is string => accountOf(name) !== null);
    } catch {
      return this.memory;
    }
  }

  private write(names: readonly string[]): void {
    this.memory = [];
    try {
      if (names.length > 0) globalThis.localStorage.setItem(ERASE_MARK_KEY, JSON.stringify(names));
      else globalThis.localStorage.removeItem(ERASE_MARK_KEY);
    } catch {
      this.memory = names;
    }
  }
}
