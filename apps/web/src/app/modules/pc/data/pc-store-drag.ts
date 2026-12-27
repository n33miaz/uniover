import { HttpErrorResponse } from '@angular/common/http';
import { inject, signal } from '@angular/core';
import { PcChoice } from '../../../core/direct/pc-choice';
import { CANCELLED, type PcFailure } from './pc-failure';
import { PcStoreButton } from './pc-store-button';
import { UP_RETRY_BACKOFF_MS } from './pc-store-held-keys';
import { ignore, type PcStoreInput } from './pc-store-input';
import type { PcStoreNotices } from './pc-store-notices';
import type { PcStorePointer } from './pc-store-pointer';

/** O `UP` normal espera os movimentos em voo por até isto; passou, solta mesmo assim (botão preso é pior que um passo curto). */
export const UP_DRAIN_MS = 1_500;

/** What the held left button needs from the store that owns it. */
export interface PcStoreDragHost {
  readonly canSend: () => boolean;
  /** The account and PC (`PcChoice.scope`) the state of the store belongs to. */
  readonly account: () => string;
  /** Drops what belonged to the previous account or PC, if it changed. */
  readonly syncAccount: () => void;
  /** Throws `AccountChanged` if `owner` is no longer the account and the PC in use. */
  readonly assertAccount: (owner: string | null) => void;
  /** For a press that may land after its PC was left: the returned function releases it there, and only in that case. */
  readonly lateRelease: (up: (pc: string) => Promise<void>) => () => void;
  /** What is held changed: turns the heartbeat on or off. */
  readonly changed: () => void;
  readonly pointer: PcStorePointer;
  readonly input: PcStoreInput;
  readonly notices: PcStoreNotices;
}

/**
 * The left button held on the PC (dragging) for `PcStore`: the press, the release and what is known about it meanwhile.
 *
 * Created by the store, in its injection context.
 */
export class PcStoreDrag {
  private readonly choice = inject(PcChoice);

  constructor(private readonly host: PcStoreDragHost) {}

  /** O botão esquerdo está apertado (arrastar). */
  readonly dragging = signal(false);
  /**
   * Os pedidos do botão (`DOWN` e `UP`) saem em fila: um `UP` só parte depois que o `DOWN` anterior terminou (resposta,
   * erro ou tempo esgotado). São pedidos HTTP independentes, e um `UP` que passasse na frente do `DOWN` o deixaria apertado.
   */
  private buttonTail: Promise<unknown> = Promise.resolve();
  /** The `DOWN` and `UP` requests of the left button. */
  private readonly button = new PcStoreButton({
    queue: (task) => this.queueButton(task),
    assertAccount: (owner) => this.host.assertAccount(owner),
    lateRelease: (up) => this.host.lateRelease(up),
  });
  /** Cada aperto tem o seu número: um `DOWN` atrasado só pede mais um `UP` se ainda é o último. */
  private downEpoch = 0;
  /** Um `DOWN` foi pedido e o `UP` ainda não foi confirmado: o botão pode estar apertado no PC. */
  private maybeHeld = false;
  /** Há um `DOWN` ou um `UP` a caminho (barra o segundo toque do "Arrastar"). */
  private dragBusy = false;
  /** O `DOWN` ainda está saindo (do início da espera pelo movimento até a resposta). */
  private starting = false;
  /** Pediram para soltar enquanto o `DOWN` saía: assim que ele termina, o `UP` segue. */
  private releaseWanted = false;
  /** A página foi escondida nesse meio tempo: o `UP` que segue o `DOWN` leva `keepalive`. */
  private releaseKeepalive = false;

  /** Há um `DOWN` ou um `UP` a caminho. */
  get busy(): boolean {
    return this.dragBusy;
  }

  /** O número do último aperto do botão pedido. */
  get pressEpoch(): number {
    return this.downEpoch;
  }

  /** The button is, or may be, pressed on the PC, or its press is on the way. */
  get mayBeHeld(): boolean {
    return this.maybeHeld || this.starting || this.dragging();
  }

  /** Ends when the requests of the button asked so far ended. */
  get tail(): Promise<unknown> {
    return this.buttonTail;
  }

  /** Aperta o botão esquerdo e o mantém (arrastar); chamar de novo solta. Um segundo toque com o pedido a caminho é ignorado. */
  async toggle(): Promise<PcFailure | null> {
    this.host.syncAccount();
    if (this.dragBusy) return null;
    return this.dragging() ? this.release() : this.start();
  }

  /**
   * Aperta o botão esquerdo e o mantém até `release()`. Enquanto o aperto não termina, o movimento do dedo fica retido
   * (o ponteiro só anda com o botão já apertado). Se o aperto falhar ou ficar sem resposta, ele pode ter chegado ao PC:
   * manda o `UP` logo depois que o `DOWN` terminou (soltar nunca faz mal).
   */
  start(): Promise<PcFailure | null> {
    this.host.syncAccount();
    if (this.dragging() || this.dragBusy) return Promise.resolve(null);
    if (!this.host.canSend()) return Promise.resolve(this.host.notices.blocked());
    this.dragBusy = true;
    this.starting = true;
    return this.runStart(this.host.account());
  }

  private async runStart(asked: string | null): Promise<PcFailure | null> {
    const epoch = ++this.downEpoch;
    try {
      // O aperto espera o movimento já enviado terminar (o dedo ficou parado até a pressão longa, então quase sempre já
      // terminou): o botão nunca é apertado antes de o ponteiro chegar onde o dedo parou. Se o movimento não termina no
      // prazo, o aperto é abandonado com um aviso (nada foi apertado).
      // O movimento feito depois fica retido já daqui (e até o aperto confirmar): o ponteiro só anda com o botão apertado.
      this.host.pointer.hold();
      if (!(await this.host.pointer.settle())) return this.host.notices.abandoned();
      // Os cliques que já saíram terminam antes do aperto (por até o mesmo prazo): o botão nunca é apertado por trás deles.
      if (!(await this.host.input.settleClicks())) {
        return this.host.notices.abandoned(
          $localize`:@@pc.error.click-stuck:O PC não respondeu ao clique; o arrasto não foi enviado.`,
        );
      }
      // A conta trocou enquanto o movimento saía: o aperto era de outra pessoa e não vai ao PC desta.
      if (this.choice.scope() !== asked) return CANCELLED;
      // Pediram para soltar enquanto o movimento saía: apertar agora só para soltar é desperdício, e arriscado.
      if (this.releaseWanted) return null;
      this.maybeHeld = true;
      const failure = await this.host.notices.run(async () => {
        const timedOut = await this.button.down(
          asked,
          () => epoch === this.downEpoch && !this.dragging() && !this.starting,
        );
        if (timedOut) throw new HttpErrorResponse({ status: 504 });
      });
      if (this.choice.scope() !== asked) return failure;
      const wanted = this.releaseWanted;
      let released = false;
      if (failure !== null || wanted) {
        // Pediram para soltar: insiste um pouco (a pessoa já saiu; ninguém mais vai tentar de novo).
        released =
          (await this.button.upWithRetry(
            asked,
            wanted ? UP_RETRY_BACKOFF_MS.length + 1 : 1,
            this.releaseKeepalive,
          )) === null;
      }
      if (released) this.maybeHeld = false;
      // Apertou e ninguém pediu para soltar: a tela mostra o botão apertado. Se pediram e o `UP` não passou, ele NÃO volta a
      // ser mostrado como apertado (nem ganha sinal de vida): o agente solta o que ficar sem comandos.
      if (failure === null && !wanted) this.setDragging(true);
      return failure;
    } finally {
      this.releaseWanted = false;
      this.releaseKeepalive = false;
      this.starting = false;
      this.dragBusy = false;
      this.host.pointer.resume();
    }
  }

  /**
   * Solta o botão esquerdo se ele está, ou pode estar, apertado; sem botão apertado não faz nada. Funciona mesmo com o PC
   * marcado como desconectado (um `UP` a mais é inofensivo). Se o `DOWN` ainda está saindo, o `UP` vai quando ele
   * termina. Com `persistent` (ninguém mais vai tentar: saiu da tela, o dedo saiu) o `UP` é repetido se falhar.
   */
  async release(options: { readonly persistent?: boolean } = {}): Promise<PcFailure | null> {
    this.host.syncAccount();
    if (this.starting) {
      this.releaseWanted = true;
      return null;
    }
    if (this.dragBusy || (!this.maybeHeld && !this.dragging())) return null;
    const asked = this.host.account();
    this.dragBusy = true;
    try {
      // O `UP` só sai depois de o último movimento chegar: o botão é solto onde o dedo terminou, não onde o ponteiro estava
      // quando o `UP` partiu. A espera tem teto para um pedido de movimento preso nunca deixar o botão apertado.
      await this.host.pointer.settle(UP_DRAIN_MS);
      if (this.choice.scope() !== asked) return CANCELLED;
      const failure = options.persistent
        ? await this.button.upWithRetry(asked, UP_RETRY_BACKOFF_MS.length + 1)
        : await this.host.notices.run(() => this.button.up(asked));
      if (!failure && this.choice.scope() === asked) {
        this.maybeHeld = false;
        this.setDragging(false);
      }
      return failure;
    } finally {
      this.dragBusy = false;
    }
  }

  /**
   * A página vai sumir (`pagehide`) ou foi para o segundo plano: solta o botão agora, com `keepalive` para o navegador
   * terminar o pedido mesmo se a página morrer. Síncrono de propósito: não há tempo de esperar o movimento pendente. Com o
   * `DOWN` ainda em voo o `UP` espera a vez dele na fila (e, se a página morre de vez, sai também um imediato).
   */
  releaseOnHide(dying: boolean): void {
    if (this.starting) {
      // O `DOWN` ainda está saindo: um `UP` agora poderia passar na frente dele. O `UP` (com `keepalive`) é o próximo da
      // fila, assim que o `DOWN` terminar.
      this.releaseWanted = true;
      this.releaseKeepalive = true;
      // A página morre agora: o `UP` da fila pode nunca sair. Um `UP` imediato com `keepalive` vai também, sabendo que
      // ele pode passar na frente do `DOWN` (são pedidos independentes). O pior caso é um `DOWN` que chega depois do `UP`
      // e deixa o botão apertado; ele é limitado pela soltura automática do agente (30 s sem comandos) e, se a rede
      // demorar mais de 5 s, o agente rejeita o `DOWN` velho. Só no `pagehide` definitivo.
      if (dying && this.maybeHeld) void this.button.upNow();
      return;
    }
    if (!this.maybeHeld && !this.dragging()) return;
    void this.button.upNow().then((ok) => {
      if (!ok || this.starting) return;
      this.maybeHeld = false;
      this.setDragging(false);
    });
  }

  /** The account or the PC changed: the button was pressed on the previous one, and its agent releases it by itself. */
  discard(): void {
    this.maybeHeld = false;
    this.releaseWanted = false;
    this.releaseKeepalive = false;
    this.setDragging(false);
  }

  /** Marca o botão como apertado (ou solto) na tela e liga (ou desliga) o sinal de vida que o mantém. */
  private setDragging(value: boolean): void {
    this.dragging.set(value);
    this.host.changed();
  }

  /** Põe um pedido do botão na fila: ele só parte quando o anterior terminou, de um jeito ou de outro. */
  private queueButton<T>(task: () => Promise<T>): Promise<T> {
    const run = this.buttonTail.then(task, task);
    this.buttonTail = run.then(ignore, ignore);
    return run;
  }
}
