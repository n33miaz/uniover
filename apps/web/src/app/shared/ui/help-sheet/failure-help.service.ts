import { Injectable, computed, signal } from '@angular/core';
import { failureHelpFor, type FailureHelp, type FailureHelpKind } from './failure-help';

/** O pedido de ajuda de uma ação que falhou: a causa, o texto exato (se houver) e como repetir a ação. */
export interface FailureHelpRequest {
  readonly kind: FailureHelpKind;
  /** O texto específico da falha; sem ele vale a frase padrão da causa. */
  readonly detail?: string | null;
  /** Repete a ação que falhou; sem ele a folha não oferece "Tentar de Novo". */
  readonly retry?: (() => void) | null;
}

/** O que a folha mostra: o texto já resolvido e se há o que repetir. */
export interface FailureHelpView {
  readonly help: FailureHelp;
  readonly canRetry: boolean;
}

/**
 * A falha que a folha de ajuda está mostrando agora. Uma por vez: uma falha nova substitui a anterior (a mais recente é
 * a que a pessoa acabou de provocar). Quem falha chama `open`; quem hospeda a folha (`FailureHelpHost`) lê `view`.
 */
@Injectable({ providedIn: 'root' })
export class FailureHelpService {
  private readonly request = signal<FailureHelpRequest | null>(null);

  readonly view = computed<FailureHelpView | null>(() => {
    const request = this.request();
    if (!request) return null;
    return {
      help: failureHelpFor(request.kind, request.detail),
      canRetry: typeof request.retry === 'function',
    };
  });

  /** Abre a folha para uma ação que falhou. */
  open(request: FailureHelpRequest): void {
    this.request.set(request);
  }

  /** A folha saiu sem repetir nada. */
  close(): void {
    this.request.set(null);
  }

  /** A pessoa pediu para repetir: a folha sai antes, para a nova falha (se houver) abri-la de novo. */
  retry(): void {
    const request = this.request();
    this.request.set(null);
    request?.retry?.();
  }
}
