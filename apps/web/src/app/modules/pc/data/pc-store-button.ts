import { inject } from '@angular/core';
import { PcChoice } from '../../../core/direct/pc-choice';
import { PcApi } from './pc-api';
import { CANCELLED, PcFailure, pcFailureOf } from './pc-failure';
import { AccountChanged, UP_RETRY_BACKOFF_MS, pause } from './pc-store-held-keys';
import { ignore, raceTimeout } from './pc-store-input';

/**
 * Quanto o aperto do botão (`DOWN`) espera a resposta. A API desiste em 5 s e devolve 504; passou disto sem resposta, o
 * botão pode estar apertado no PC sem a tela saber, e a saída segura é soltar já.
 */
export const DOWN_TIMEOUT_MS = 6_000;

/** What the requests of the left button need from the store that owns it. */
export interface PcStoreButtonHost {
  /** Puts a request of the button in the queue of the store: it leaves when the previous one ended, either way. */
  readonly queue: <T>(task: () => Promise<T>) => Promise<T>;
  /** Throws `AccountChanged` when the account or the PC is no longer the one that asked. */
  readonly assertAccount: (owner: string | null) => void;
  /** For a press that may land after its PC was left: the returned function releases it there, and only in that case. */
  readonly lateRelease: (up: (pc: string) => Promise<void>) => () => void;
}

/**
 * The `DOWN` and `UP` requests of the left button for `PcStoreDrag`: the deadline of the press and the retries of the release.
 * Their order and the state of the button on the screen stay there.
 *
 * Created by `PcStoreDrag`, in its injection context.
 */
export class PcStoreButton {
  private readonly api = inject(PcApi);
  private readonly choice = inject(PcChoice);

  constructor(private readonly host: PcStoreButtonHost) {}

  /**
   * O `DOWN` na fila, com tempo limite; devolve se o tempo acabou. Se ele ainda responder depois, solta de novo (uma vez),
   * caso `stillUnwanted` confirme que nenhum aperto novo começou.
   */
  down(owner: string | null, stillUnwanted: () => boolean): Promise<boolean> {
    return this.host.queue(() => this.downRequest(owner, stillUnwanted));
  }

  /** O `UP` na fila, só se a conta que apertou ainda é a da sessão. */
  up(owner: string | null): Promise<void> {
    return this.host.queue(() => this.upRequest(owner));
  }

  /**
   * Tenta o `UP` até `attempts` vezes, com as esperas de `UP_RETRY_BACKOFF_MS`; devolve a última falha ou `null`. Para de
   * tentar assim que a conta deixa de ser a que apertou o botão.
   */
  async upWithRetry(
    owner: string | null,
    attempts: number,
    keepalive = false,
  ): Promise<PcFailure | null> {
    let failure: PcFailure | null = null;
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt > 0) {
        await pause(UP_RETRY_BACKOFF_MS[attempt - 1] ?? 0);
        if (this.choice.scope() !== owner) return failure;
      }
      failure = await this.tryUp(owner, keepalive);
      if (failure === null) return null;
      // Desistiu porque a conta mudou: tentar de novo (e esperar para isso) seria inútil.
      if (failure === CANCELLED) return failure;
    }
    return failure;
  }

  /** `UP` imediato com `keepalive`, fora da fila (a página está morrendo); devolve se passou. Nunca lança. */
  async upNow(): Promise<boolean> {
    try {
      await this.api.click('LEFT', 'UP', { keepalive: true });
      return true;
    } catch {
      return false;
    }
  }

  /** O `UP` da fila, só se a conta que apertou ainda é a da sessão (senão iria ao PC de outra pessoa). */
  private upRequest(owner: string | null, keepalive = false): Promise<void> {
    this.host.assertAccount(owner);
    return keepalive
      ? this.api.click('LEFT', 'UP', { keepalive: true })
      : this.api.click('LEFT', 'UP');
  }

  private async downRequest(owner: string | null, stillUnwanted: () => boolean): Promise<boolean> {
    this.host.assertAccount(owner);
    const releaseLeft = this.host.lateRelease((pc) => this.api.click('LEFT', 'UP', { pc }));
    const call = this.api.click('LEFT', 'DOWN');
    const timedOut = await raceTimeout(call, DOWN_TIMEOUT_MS);
    if (timedOut) {
      call.then(() => {
        releaseLeft();
        // O botão chegou a apertar depois de a tela ter desistido: só solta se nenhum aperto novo começou desde então e a
        // conta ainda é a mesma (`upRequest` confere de novo na vez do pedido).
        if (stillUnwanted()) void this.tryUp(owner);
      }, ignore);
    }
    return timedOut;
  }

  /** `UP` do botão esquerdo, na fila e sem aviso na tela; devolve a falha, se houve. Nunca lança. */
  private async tryUp(owner: string | null, keepalive = false): Promise<PcFailure | null> {
    try {
      await this.host.queue(() => this.upRequest(owner, keepalive));
      return null;
    } catch (error) {
      // A conta mudou antes da vez do `UP`: desistência calada, não uma falha.
      return error instanceof AccountChanged ? CANCELLED : pcFailureOf(error);
    }
  }
}
