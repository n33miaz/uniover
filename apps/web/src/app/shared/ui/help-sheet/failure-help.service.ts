import { DOCUMENT } from '@angular/common';
import { Injectable, computed, inject, signal } from '@angular/core';
import {
  failureHelpFor,
  type FailureHelp,
  type FailureHelpEnd,
  type FailureHelpKind,
} from './failure-help';

/** O pedido de ajuda de uma ação que falhou: a causa, o texto exato (se houver) e como repetir a ação. */
export interface FailureHelpRequest {
  readonly kind: FailureHelpKind;
  /** O texto específico da falha; sem ele vale a frase padrão da causa. */
  readonly detail?: string | null;
  /** Repete a ação que falhou; sem ele a folha não oferece "Tentar de Novo". */
  readonly retry?: (() => void) | null;
  /** O que encerra a falha sozinha; sem isto só a pessoa fecha a folha. */
  readonly until?: FailureHelpEnd;
}

/** O que a folha mostra: o texto já resolvido e se há o que repetir. */
export interface FailureHelpView {
  /** Muda a cada falha aberta: é o que faz o hospedeiro desenhar uma folha nova. */
  readonly key: number;
  readonly help: FailureHelp;
  readonly canRetry: boolean;
  /** A causa acabou: a folha sai sozinha. */
  readonly ended: boolean;
}

/**
 * A falha que a folha de ajuda está mostrando agora. Uma por vez: uma falha nova substitui a anterior (a mais recente é
 * a que a pessoa acabou de provocar). Quem falha chama `open`; quem hospeda a folha (`FailureHelpHost`) lê `view`.
 */
@Injectable({ providedIn: 'root' })
export class FailureHelpService {
  private readonly doc = inject(DOCUMENT);
  /** A falha em exibição e a chave dela, juntas: uma só escrita troca as duas e nada fica pela metade. */
  private readonly current = signal<{
    key: number;
    request: FailureHelpRequest;
    ended: boolean;
  } | null>(null);
  private opened = 0;

  /**
   * Quem tinha o foco quando a primeira folha da sequência abriu. Uma falha que substitui a folha aberta não o troca
   * (o foco que a folha antiga tirou do DOM não é de ninguém); ele só se renova quando a folha sai de vez.
   */
  private _opener: Element | null = null;
  get opener(): Element | null {
    return this._opener;
  }

  readonly view = computed<FailureHelpView | null>(() => {
    const current = this.current();
    if (!current) return null;
    return {
      key: current.key,
      help: failureHelpFor(current.request.kind, current.request.detail),
      canRetry: typeof current.request.retry === 'function',
      ended: current.ended,
    };
  });

  /** Abre a folha para uma ação que falhou. Sempre vale como falha nova, mesmo com o mesmo objeto de pedido. */
  open(request: FailureHelpRequest): void {
    if (!this.current()) this._opener = this.doc.activeElement;
    this.current.set({ key: ++this.opened, request, ended: false });
  }

  /** A causa `end` acabou: a folha que só existia por ela desce como no "Fechar", e qualquer outra fica. */
  ended(end: FailureHelpEnd): void {
    this.current.update((current) =>
      current?.request.until === end ? { ...current, ended: true } : current,
    );
  }

  /**
   * A folha saiu sem repetir nada. Com `key`, só vale se a falha em exibição ainda é aquela: uma folha que termina de
   * descer depois de outra falha ter chegado não apaga a nova.
   */
  close(key?: number): void {
    const current = this.current();
    if (!current || (key !== undefined && key !== current.key)) return;
    this.current.set(null);
    // A folha já devolveu o foco: guardar o elemento só o prenderia na memória depois de a tela sair.
    this._opener = null;
  }

  /**
   * A pessoa pediu para repetir: a folha sai antes, para a nova falha (se houver) abri-la de novo. Com `key`, só repete
   * a ação da falha que a pessoa viu.
   */
  retry(key?: number): void {
    const current = this.current();
    if (!current || (key !== undefined && key !== current.key)) return;
    this.current.set(null);
    this._opener = null;
    current.request.retry?.();
  }
}
