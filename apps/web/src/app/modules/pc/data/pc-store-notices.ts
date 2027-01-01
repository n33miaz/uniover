import { computed, effect, inject, signal, untracked } from '@angular/core';
import { SlowCommandWatch } from '../../../core/connectivity/slow-command';
import { PcChoice } from '../../../core/direct/pc-choice';
import { ClientTelemetry } from '../../../core/telemetry/client-telemetry';
import { PcApi } from './pc-api';
import { PcDirect } from './pc-direct';
import { CANCELLED, PcFailure, acceptOnPc, pcFailureOf } from './pc-failure';
import { AccountChanged } from './pc-store-held-keys';

/** Quanto tempo o aviso de toque abandonado fica na tela, mesmo que o movimento seguinte dê certo. */
export const ABANDONED_NOTICE_MS = 4_000;

/** Quanto esperar o computador contar à nuvem o estado deste celular antes de ler de novo (ver `requestApproval`). */
export const APPROVAL_ECHO_MS = 1_500;

/** O computador espera o dono liberar este aparelho (a pergunta está aberta, ou ainda não o reconhece). */
function waitsForApproval(failure: PcFailure | null): boolean {
  return failure?.kind === 'device-pending' || failure?.kind === 'device-unknown';
}

/** What the notices need from the store that owns them. */
export interface PcStoreNoticesHost {
  readonly canSend: () => boolean;
  /** The PC exists but is disconnected now. */
  readonly offline: () => boolean;
  /** Reads the state of the PC again. */
  readonly reread: () => void;
}

/**
 * The commands of `PcStore` that answer with a failure: the notice on the screen, the approval the PC waits for and the
 * reading of the state a failure asks for.
 *
 * Created by the store, in its injection context.
 */
export class PcStoreNotices {
  private readonly api = inject(PcApi);
  private readonly direct = inject(PcDirect);
  private readonly choice = inject(PcChoice);
  /** O comando sem resposta ganha o aviso "O PC não está respondendo"; a falha vai para a telemetria privada. */
  private readonly slow = inject(SlowCommandWatch);
  private readonly telemetry = inject(ClientTelemetry);

  constructor(private readonly host: PcStoreNoticesHost) {
    // The owner answered on the PC, or the channel that said so closed: the command refused meanwhile is old news.
    let waited = false;
    effect(() => {
      const waits = this.direct.waitsForAccept();
      if (waited && !waits && untracked(this.latest)?.acceptOnPc) this.latest.set(null);
      waited = waits;
    });
  }

  /** Aviso de toque abandonado ainda na tela: um movimento que dá certo não o apaga (só o tempo ou uma falha mais nova). */
  private stickyNotice: PcFailure | null = null;
  /** A permissão que o computador espera o dono liberar: o "Tentar de Novo" refaz um pedido dessa mesma permissão. */
  private approvalScope: 'control' | 'power' = 'control';

  /**
   * A última falha de um comando ou movimento. Some ao próximo sucesso; o de um comando não apaga o toque abandonado nem o
   * aviso de que o computador espera liberar este aparelho.
   */
  private readonly latest = signal<PcFailure | null>(null);
  private readonly accept = acceptOnPc();

  /**
   * O aviso na tela: a última falha, ou "Aceite no PC" enquanto o canal direto diz que o PC espera o dono responder (o movimento
   * do ponteiro é recusado sem resposta, e a tela pareceria travada). A aprovação deste aparelho tem o próprio aviso, com o
   * botão de pedir de novo, e fica.
   */
  readonly notice = computed(() => {
    const latest = this.latest();
    return this.direct.waitsForAccept() && !waitsForApproval(latest) ? this.accept : latest;
  });

  /**
   * A movement worked: the notice goes away, unless it is a sticky one. Through the cloud a movement the PC refused counts as
   * sent, so it says nothing about a PC that waits for its owner: only a command does.
   */
  moved(): void {
    if (this.stickyNotice === null && !this.latest()?.acceptOnPc) this.latest.set(null);
  }

  /** The account or the PC changed: the notice and the approval belonged to the previous one. */
  discard(): void {
    this.latest.set(null);
    this.approvalScope = 'control';
  }

  /**
   * Refaz, sem mover o ponteiro, o pedido de confirmação deste celular no computador. Um movimento nulo não mexe em nada,
   * e ao recebê-lo o computador abre a pergunta de novo (se a anterior sumiu há mais de 30 s). Se o que espera é a permissão
   * de energia, o pedido é de energia (ver `approvalScope`): o movimento só perguntaria pelo controle.
   *
   * O computador não responde ao movimento de um celular sem confirmação: ele conta o estado à nuvem logo em seguida, e a
   * nuvem passa a recusar na hora. Por isso um pedido aceito ainda não quer dizer "liberado": um segundo, pouco depois, lê o
   * estado que o computador acabou de contar. Só quando esse também passa o aviso sai da tela.
   */
  async requestApproval(): Promise<PcFailure | null> {
    const account = this.choice.scope();
    // Energia: o cancelamento de uma contagem que não existe pede a mesma permissão e não mexe em nada. Com a energia
    // liberada ele volta "a contagem já acabou", o que aqui conta como liberado.
    const power = this.approvalScope === 'power';
    const send = (): Promise<unknown> =>
      power
        ? this.api.power('CANCEL_SHUTDOWN', false, crypto.randomUUID())
        : this.api.pointer(0, 0);
    const probe = async () => {
      const failure = await this.command(async () => {
        await send().catch((error: unknown) => {
          if (this.choice.scope() !== account) return;
          if (power && pcFailureOf(error).kind === 'countdown-gone') return;
          throw error;
        });
        if (this.choice.scope() !== account) throw new AccountChanged();
      });
      if (power && waitsForApproval(failure)) this.approvalScope = 'power';
      return failure;
    };
    const first = await probe();
    if (first !== null) return first;
    await new Promise<void>((resolve) => setTimeout(resolve, APPROVAL_ECHO_MS));
    if (this.choice.scope() !== account) return CANCELLED;
    const second = await probe();
    if (second === null && this.choice.scope() === account) {
      this.approvalScope = 'control';
      this.moved();
      this.direct.retryNow();
    }
    return second;
  }

  /** Um comando de energia: se o computador espera o dono liberar, o "Tentar de Novo" pede a energia, não o controle. */
  async powerCommand(call: () => Promise<void>): Promise<PcFailure | null> {
    const account = this.choice.scope();
    const failure = await this.command(call);
    if (this.choice.scope() === account) {
      this.approvalScope = waitsForApproval(failure) ? 'power' : 'control';
    }
    return failure;
  }

  /** O clique (ou o aperto) desistiu por um movimento que não terminou: nada foi enviado, e a tela avisa. */
  abandoned(
    message = $localize`:@@pc.error.move-stuck:O PC não acompanhou o movimento; o toque não foi enviado.`,
  ): PcFailure {
    const failure: PcFailure = { kind: 'timeout', message };
    this.noteFailure(failure);
    // Ele fica na tela por alguns segundos: os movimentos que vêm logo depois (e dão certo) não o apagam antes de ser lido.
    this.stickyNotice = failure;
    setTimeout(() => {
      if (this.stickyNotice !== failure) return;
      this.stickyNotice = null;
      if (this.latest() === failure) this.latest.set(null);
    }, ABANDONED_NOTICE_MS);
    return failure;
  }

  async command(call: () => Promise<void>): Promise<PcFailure | null> {
    if (!this.host.canSend()) return this.blocked();
    return this.run(call);
  }

  async run(call: () => Promise<void>): Promise<PcFailure | null> {
    const done = this.slow.begin('pc');
    const asked = this.choice.scope();
    const shown = this.latest();
    try {
      await call();
      if (this.choice.scope() === asked) this.clearNotice(shown);
      return null;
    } catch (error) {
      // A conta ou o PC mudou: nada de aviso nem de releitura do estado para quem está agora.
      if (error instanceof AccountChanged || this.choice.scope() !== asked) return CANCELLED;
      const failure = pcFailureOf(error);
      this.noteFailure(failure);
      return failure;
    } finally {
      done();
    }
  }

  /** A command worked: the failure shown when it left is over. A newer one, a sticky one or a pending approval stays. */
  private clearNotice(shown: PcFailure | null): void {
    if (shown === null || this.latest() !== shown) return;
    if (this.stickyNotice === null && !waitsForApproval(shown)) this.latest.set(null);
  }

  blocked(): PcFailure {
    return this.host.offline()
      ? { kind: 'offline', message: $localize`:@@pc.error.offline:O PC está desconectado.` }
      : {
          kind: 'unavailable',
          message: $localize`:@@pc.error.unavailable:Nenhum PC com o controle ligado.`,
        };
  }

  /** Um PC que sumiu (ou deixou de ter o controle) muda a tela na hora, sem esperar a próxima leitura. */
  noteFailure(failure: PcFailure, quiet = false): void {
    if (!quiet) {
      this.stickyNotice = null; // uma falha mais nova substitui o aviso que estava preso
      if (waitsForApproval(failure)) this.approvalScope = 'control'; // quem pediu energia volta a marcar depois
      this.latest.set(failure);
    }
    if (failure.kind !== 'cancelled') {
      this.telemetry.record({
        kind: 'command-failure',
        module: 'pc',
        code: failure.acceptOnPc ? 'accept-on-pc' : failure.kind,
        transport: this.direct.canUse() ? 'direct' : 'cloud',
      });
    }
    // Também quando o agente foi atualizado (ou trocado) depois da última leitura: as capacidades que a tela mostra vêm dela.
    if (
      failure.kind === 'offline' ||
      failure.kind === 'unavailable' ||
      failure.kind === 'key-unsupported' ||
      // The chosen PC may have been removed from the account: the reading confirms it.
      (failure.kind === 'not-found' && this.choice.id() !== null)
    )
      this.host.reread();
  }
}
