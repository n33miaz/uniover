import { DOCUMENT } from '@angular/common';
import { inject } from '@angular/core';
import { TV_CONFIG } from './tv-config';
import { TvPcBack } from './tv-pc-back';
import { TvStateCache } from './tv-state-cache';
import type { TvShortcut, TvState } from './tv-types';

/** O que o `TvStore` oferece para que o último estado visto da TV e os ícones dos apps fiquem guardados no aparelho. */
export interface TvStorePersistenceHost {
  /** A conta de quem são o estado e os atalhos guardados (`null` = nenhuma ainda). */
  readonly account: () => string | null;
  /** A TV em uso na escolha (`null` = a padrão, de antes de haver várias TVs). */
  readonly scope: () => string | null;
  /** O último estado visto, ou `null` quando ainda não há um nesta tela. */
  readonly state: () => TvState | null;
  setState(state: TvState | null): void;
  /** A hora (ms) em que o último estado chegou, ou `null`. */
  readonly seenAt: () => number | null;
  setSeenAt(seenAt: number | null): void;
  /** A última lista de atalhos confirmada pelo servidor, ou `null`. */
  readonly shortcuts: () => TvShortcut[] | null;
  /** Põe na tela a lista que o aparelho guarda, até o servidor responder. */
  restoreShortcuts(list: TvShortcut[] | null): void;
  /** Sem rede o estado guardado não vale como "visto agora". */
  readonly linkOffline: () => boolean;
  /** Recomeça ou para o vigia da "TV ligando" com a conexão do estado guardado. */
  watchWaking(waking: boolean): void;
  /** O estado antigo foi apagado: nada do que se sabia dele (até o "agente fora") vale agora. */
  readonly stateCleared: () => void;
}

/**
 * O último estado visto da TV e os ícones dos apps, guardados no aparelho para abrir a tela sem rede.
 * Tudo é de uma conta e de uma TV (`scope`, `null` = a padrão). Um estado antigo não volta como se fosse
 * de agora: a primeira leitura com rede é esperada de novo. Um armazenamento bloqueado ou cheio nunca
 * falha para quem chama.
 */
export class TvStorePersistence {
  private readonly doc = inject(DOCUMENT);
  private readonly config = inject(TV_CONFIG);
  private readonly cache = new TvStateCache(this.doc);
  private readonly pcBack = inject(TvPcBack);
  /** The state already told to who waits for the PC: the list of apps alone also saves it again. */
  private toldAt: number | null = null;

  constructor(private readonly host: TvStorePersistenceHost) {}

  /** Lê o que foi guardado na visita anterior, quando não há rede e ainda não há estado nesta tela. */
  hydrate(): void {
    const account = this.host.account();
    if (this.host.state() || !this.host.linkOffline() || account === null) return;
    const seen = this.cache.load(account, this.host.scope());
    if (!seen) return;
    this.host.setState(seen.state);
    this.host.watchWaking(seen.state.connection === 'waking');
    this.host.setSeenAt(seen.seenAt);
    this.host.restoreShortcuts(seen.shortcuts);
  }

  /** A lista de atalhos guardada para esta TV desta conta, ou `null` se nada foi guardado. */
  loadShortcuts(account: string | null, scope: string | null): TvShortcut[] | null {
    if (account === null) return null;
    const seen = this.cache.load(account, scope);
    return seen?.shortcuts ?? null;
  }

  /** Guarda o estado visto agora e a lista de atalhos que o acompanha. */
  persist(): void {
    const account = this.host.account();
    const state = this.host.state();
    const seenAt = this.host.seenAt();
    if (account === null || !state || seenAt === null) return;
    if (seenAt !== this.toldAt) {
      this.toldAt = seenAt;
      if (state.agentOnline) this.pcBack.tell();
    }
    this.cache.save(account, this.host.scope(), {
      state,
      seenAt,
      shortcuts: this.host.shortcuts(),
    });
  }

  /** O estado de uma visita antiga não volta à tela como se fosse o de agora. */
  forgetOldState(): void {
    const seenAt = this.host.seenAt();
    if (seenAt === null || Date.now() - seenAt <= this.config.stateFreshMs) return;
    this.host.setState(null);
    this.host.setSeenAt(null);
    this.host.stateCleared();
  }

  /** As chaves sem conta, de antes, não dizem de quem é o que guardam: ninguém as lê, e as apaga. */
  discardLegacy(account: string | null): void {
    if (account !== null) this.cache.discardLegacy();
  }

  /** A conta mudou: o que ficou guardado dos ícones era da outra. */
  reset(): void {
    this.cache.reset();
  }

  /** Mantém os ícones da lista (os primeiros que cabem no limite); não reescreve se nada mudou. */
  saveIcons(account: string, list: readonly TvShortcut[]): void {
    this.cache.saveIcons(account, list);
  }
}
