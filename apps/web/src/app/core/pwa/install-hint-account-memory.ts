import { computed, signal } from '@angular/core';
import { InstallHintAnswer, InstallHintAnswers, PreferencesApi } from '../modules/preferences-api';
import { ALL_SCOPES, INSTALL_HINT_SYNC_TIMEOUT_MS } from './install-hint-helpers';
import {
  HintMemory,
  InstallScope,
  accountPart,
  markAdopter,
  mergeMemory,
  readAdopter,
  readMemory,
  readRemoteMemory,
  sameAccountPart,
  sameMemory,
  sane,
  writeMemory,
} from './install-hint-memory';

/**
 * O que a pessoa já respondeu à dica de instalação, por app: a memória do aparelho, a da conta e a passagem de uma para a
 * outra. Não sabe da janela nem do pedido do navegador; quem decide se a folha abre é `InstallHintService`, dono único
 * desta instância.
 */
export class InstallHintAccountMemory {
  private readonly memories = signal<Readonly<Partial<Record<InstallScope, HintMemory>>>>({});
  /**
   * De quem é a memória local: a da conta da sessão depois de `syncAccount`; antes disso (ou sem sessão) é a do aparelho,
   * que `syncAccount` entrega à primeira conta que se confirmar e esvazia.
   */
  private readonly _account = signal<string | null>(null);
  readonly account = this._account.asReadonly();
  /** A conta cuja resposta já foi casada com a do aparelho (ou que não respondeu a tempo): ver `syncAccount`. */
  private readonly _syncedFor = signal<string | null>(null);
  private syncingAccount: string | null = null;
  /** A conta cuja resposta foi lida de verdade (sem falha nem prazo): enquanto não for, uma nova chamada tenta de novo. */
  private syncedOk: string | null = null;
  /**
   * O que foi dito antes de se saber de que conta é (a janela instalada que se reconhece ao abrir, uma resposta durante a
   * troca de conta): fica só aqui e entra na memória da conta que se confirmar. Nunca vai para o balde do aparelho.
   */
  private pending: Partial<Record<InstallScope, HintMemory>> = {};
  /** Uma troca de conta está em curso (a anterior saiu, a nova ainda não foi confirmada): nada vai para o balde do aparelho. */
  private buffering = false;
  private accountGuard: () => boolean = () => true;
  /** Quem hospeda a folha espera isto ser a conta da sessão antes de abrir sozinha, para não perguntar o que a conta já sabe. */
  readonly syncedFor = this._syncedFor.asReadonly();
  /**
   * O último "Agora não" (ou abertura automática) de QUALQUER app: o prazo de 30 dias vale para a folha automática de todos
   * juntos, para ela não pedir uma vez por app. "Instalado" e "nunca" seguem por app (cada módulo é outro app).
   */
  readonly lastDismissedAt = computed(() =>
    ALL_SCOPES.reduce<number | undefined>(
      (latest, scope) => mergeMemory({ dismissedAt: latest }, this.recall(scope)).dismissedAt,
      undefined,
    ),
  );

  constructor(private readonly api: Pick<PreferencesApi, 'getInstallHint' | 'saveInstallHint'>) {}

  remember(scope: InstallScope, memory: HintMemory): void {
    const clean = { ...memory, dismissedAt: sane(memory.dismissedAt) };
    this.storeLocal(scope, clean);
    this.pushToAccount({ [scope]: clean });
  }

  /**
   * Grava no balde da conta. Sem conta conhecida: antes de qualquer sessão (a janela instalada se reconhece ao abrir) vai
   * para o balde do aparelho, que a primeira conta herda; entre trocar de conta e a resposta da nova chegar nada vai para
   * o armazenamento, fica na página (`pending`) até a conta se confirmar, para uma conta nunca escrever no balde de outra.
   */
  storeLocal(scope: InstallScope, memory: HintMemory): void {
    const clean = { ...memory, dismissedAt: sane(memory.dismissedAt) };
    this.memories.update((all) => ({ ...all, [scope]: clean }));
    const account = this.account();
    if (account !== null) writeMemory(scope, clean, account);
    else if (this.buffering) this.pending = { ...this.pending, [scope]: clean };
    else writeMemory(scope, clean, null); // sem sessão ainda (a janela instalada se reconhece ao abrir): fato do aparelho
  }

  /** Só sobe o que a conta guarda ("Agora não" e "nunca"), nunca "instalado", e só o que não está vazio. */
  private pushToAccount(answers: Partial<Record<InstallScope, HintMemory>>): void {
    if (this._syncedFor() === null || this.buffering || !this.accountGuard()) return;
    const body: Record<string, InstallHintAnswer> = {};
    for (const [scope, memory] of Object.entries(answers)) {
      const part = accountPart(memory);
      if (part.dismissedAt !== undefined || part.never) body[scope] = part;
    }
    if (Object.keys(body).length === 0) return;
    // Melhoria, nunca obrigação: sem rede a resposta fica no aparelho e sobe na próxima leitura bem-sucedida da conta.
    this.api.saveInstallHint(body).catch(() => undefined);
  }

  /**
   * Casa a memória do aparelho com a da conta. A conta vale como a memória de qualquer aparelho (o "Agora não" e o "nunca"
   * dados no iPhone valem no Safari, mesmo que o Safari tenha apagado o que guardava), e o que o aparelho sabe e a conta
   * não sobe. "Instalado" nunca passa pela conta: é do aparelho. Quem hospeda a folha espera até isto acabar
   * (`syncedFor`), com um prazo: se a conta não responde, segue só com o aparelho, e uma chamada seguinte tenta de novo
   * (e então sobe o que ficou para trás). `isCurrent` diz se a sessão ainda é desta conta quando a resposta chega;
   * `onConfirmed` roda quando a memória da conta já é a lida, antes de juntar a resposta dela.
   */
  async syncAccount(
    accountId: string,
    isCurrent: () => boolean,
    onConfirmed: () => void,
  ): Promise<void> {
    if (this.syncedOk === accountId || this.syncingAccount === accountId) return;
    this.syncingAccount = accountId;
    // Outra conta no mesmo aparelho: o que a anterior respondeu não é lido nem enviado por esta.
    if (this.account() !== null && this.account() !== accountId) {
      this.buffering = true;
      this.switchAccount(null);
    }
    try {
      const remote = await this.fetchRemote();
      if (!isCurrent()) return;
      this.accountGuard = isCurrent;
      if (this.account() !== accountId) this.adoptDeviceMemory(accountId);
      this._syncedFor.set(accountId);
      onConfirmed();
      if (remote === null) return;
      this.syncedOk = accountId;
      const ahead: Partial<Record<InstallScope, HintMemory>> = {};
      for (const scope of ALL_SCOPES) {
        const local = this.recall(scope);
        const theirs = readRemoteMemory(remote[scope]);
        const merged = mergeMemory(local, theirs);
        if (!sameMemory(merged, local)) this.storeLocal(scope, merged);
        if (!sameAccountPart(accountPart(merged), theirs)) ahead[scope] = merged;
      }
      if (Object.keys(ahead).length > 0) this.pushToAccount(ahead);
    } finally {
      if (this.syncingAccount === accountId) this.syncingAccount = null;
    }
  }

  /** A memória de um escopo no balde atual; lê o armazenamento só na primeira vez de cada escopo. */
  recall(scope: InstallScope): HintMemory {
    const cached = this.memories()[scope];
    if (cached) return cached;
    const account = this.account();
    const stored = readMemory(scope, account);
    return account === null ? mergeMemory(stored, this.pending[scope] ?? {}) : stored;
  }

  private switchAccount(accountId: string | null): void {
    this._account.set(accountId);
    this.memories.set({});
  }

  /**
   * A conta que se confirma passa a ter o seu balde. A primeira conta neste aparelho herda, uma vez, o que o aparelho
   * sabia sem conta (as chaves `v1`, que ficam onde estão para um pacote antigo ainda as achar) e todas herdam o que a
   * página guardou em `pending` antes de saber quem era. Uma conta que entra depois não herda as chaves `v1`.
   */
  private adoptDeviceMemory(accountId: string): void {
    const firstAccount = readAdopter() === null;
    for (const scope of ALL_SCOPES) {
      const own = readMemory(scope, accountId);
      let merged = mergeMemory(own, this.pending[scope] ?? {});
      if (firstAccount) merged = mergeMemory(merged, readMemory(scope, null));
      if (!sameMemory(merged, {}) && !sameMemory(merged, own))
        writeMemory(scope, merged, accountId);
    }
    if (firstAccount) markAdopter(accountId);
    this.pending = {};
    this.buffering = false;
    this.switchAccount(accountId);
  }

  /** A resposta da conta, ou nulo se a API não respondeu a tempo ou falhou (a dica segue com a memória do aparelho). */
  private async fetchRemote(): Promise<InstallHintAnswers | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), INSTALL_HINT_SYNC_TIMEOUT_MS);
      });
      return await Promise.race([this.api.getInstallHint(), timeout]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
