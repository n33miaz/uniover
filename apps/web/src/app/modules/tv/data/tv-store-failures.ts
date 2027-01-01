import { inject } from '@angular/core';
import { ClientTelemetry } from '../../../core/telemetry/client-telemetry';
import { TvPermissionService } from '../../../core/tv-permission/tv-permission.service';
import { FailureHelpService } from '../../../shared/ui/help-sheet/failure-help.service';
import { TvAccess } from './tv-access';
import { TvAdbPermission } from './tv-adb-permission';
import {
  TvFailure,
  TvFailureContext,
  TvFailureKind,
  describeFailure,
  isPermissionNeeded,
} from './tv-errors';
import { TvJoined } from './tv-joined';
import { TvPcBack } from './tv-pc-back';
import type { TvStatus } from './tv-store-status';

/** As falhas em que repetir o mesmo pedido pode dar certo (o resto precisa de outra ação antes). */
const RETRYABLE_FAILURES: ReadonlySet<TvFailureKind> = new Set<TvFailureKind>([
  'network',
  'timeout',
  'agent-reconnecting',
  'command-failed',
  'unknown',
]);

/** As falhas que a falta do "Permitir" na tela da TV explica: a TV recebeu o pedido do PC e não o atendeu. */
const PERMISSION_FAILURES: ReadonlySet<TvFailureKind> = new Set<TvFailureKind>([
  'command-failed',
  'timeout',
]);

/** What the failure handling needs from the store that owns it. */
export interface TvStoreFailuresHost {
  /** The control screen is open. */
  readonly started: () => boolean;
  readonly status: () => TvStatus;
  /** The phone controls the TV in use. */
  readonly byPhone: () => boolean;
  /** A command to the TV can leave now. */
  readonly canSend: () => boolean;
  readonly offline: () => boolean;
  /** Why the buttons are off, or `null` when they are on. */
  readonly disabledReason: () => string | null;
  /** Starts a call: checks the account and returns the epoch to check on the way back. */
  readonly begin: () => number;
  /** The answer still counts: neither the TV nor the account changed since `epoch`. */
  readonly live: (epoch: number) => boolean;
  /** Keeps what the failure of the request numbered `asked` says about the agent. */
  readonly absorb: (failure: TvFailure, asked: number) => void;
  /** Opens the sheet that makes the TV show its permission request. */
  readonly askPermission: () => void;
  /** Reads the list of apps again, out loud: it is what makes the TV ask for the ADB permission. */
  readonly refreshShortcuts: () => void;
  /** An edit of the shortcuts can leave now. */
  readonly canEditShortcuts: () => boolean;
  readonly reorder: (ids: readonly string[]) => void;
}

/**
 * What the screen does when an action fails or cannot leave: the help sheet with the cause and the retry, or the
 * permission sheet when that is what is missing.
 *
 * Created by the store, in its injection context.
 */
export class TvStoreFailures {
  private readonly access = inject(TvAccess);
  private readonly telemetry = inject(ClientTelemetry);
  private readonly joined = inject(TvJoined);
  /** A falta de permissão do ADB abre a folha que a pede, em vez de só mostrar o erro. */
  private readonly adbPermission = inject(TvAdbPermission);
  /** As TVs da conta que ainda esperam o "Permitir" na tela delas. */
  private readonly permission = inject(TvPermissionService);
  /** Uma ação que falha abre a folha de ajuda (o que houve e o que fazer), no lugar do aviso passageiro de erro. */
  private readonly help = inject(FailureHelpService);

  constructor(private readonly host: TvStoreFailuresHost) {
    inject(TvPcBack).listen(() => this.help.ended('pc-back'));
  }

  /**
   * A ação falhou: a folha de ajuda abre com a causa e o que fazer, e `retry` (quando quem chamou sabe repetir a ação)
   * vira o botão "Tentar de Novo" dela. Nada de aviso passageiro de erro: o que a pessoa precisa é do conselho.
   */
  fail(
    error: unknown,
    asked: number,
    context?: TvFailureContext,
    retry?: () => void,
    /** Se repetir pode sair agora. Por padrão é poder enviar à TV; ações só do servidor passam a própria condição. */
    canRetry: () => boolean = () => this.host.canSend(),
  ): TvFailure {
    const failure = describeFailure(error, context);
    // The list on its way brings the TV that this one became.
    if (this.joined.follows(error)) return failure;
    this.host.absorb(failure, asked);
    this.telemetry.record({ kind: 'command-failure', module: 'tv', code: failure.kind });
    // Falta de permissão do ADB: a folha "Liberar na TV" abre (ou o aviso já está na TV) e o erro não se repete em cima;
    // se a pessoa disse "Agora não", a folha de ajuda explica o que fazer.
    const handled =
      (failure.kind === 'adb-permission' && this.adbPermission.denied()) ||
      (failure.kind === 'adb-device-changed' && this.adbPermission.deviceChanged()) ||
      this.permissionExplains(failure) ||
      this.permissionLearned(error, failure);
    if (!handled) {
      // O botão só aparece quando repetir o mesmo pedido pode dar certo: sem envio possível ou com a causa na conta
      // (sessão, permissão, atalho que não existe mais), ele não faria nada ou repetiria o que não pode funcionar.
      const offer = retry && RETRYABLE_FAILURES.has(failure.kind) && canRetry() ? retry : undefined;
      // Permissão do ADB recusada depois de "Agora não": a folha de ajuda ganha o botão "Tentar de Novo",
      // que chama o refreshShortcuts barulhento (não quiet). Não repete a ação recusada.
      const adbPermissionRetry =
        failure.kind === 'adb-permission' && this.access.launch() && canRetry()
          ? () => this.host.refreshShortcuts()
          : undefined;
      // Mensagem da ajuda: quando há botão "Tentar de Novo", inclui a instrução do botão.
      let detail = failure.message;
      if (adbPermissionRetry) {
        detail = $localize`:@@tv.error.adb-unauthorized-retry:A TV ainda não liberou o app. Toque em Tentar de Novo e aceite na TV.`;
      }
      const retryFn = offer ?? adbPermissionRetry;
      this.open({
        kind: failure.help,
        detail,
        retry: retryFn ? this.guardRetry(retryFn, canRetry) : undefined,
        until: failure.until,
      });
    }
    return failure;
  }

  /** Falha de rede, de sessão ou de limite diz a causa; qualquer outra diz só o que importa aqui: não foi salvo. */
  reorderFailed(error: unknown, ids: readonly string[]): void {
    const failure = describeFailure(error);
    const known =
      failure.kind === 'network' || failure.kind === 'session' || failure.kind === 'rate-limited';
    this.open({
      // "Escolha outra opção" é conselho para a TV; a ordem quem recusou foi o servidor.
      kind: failure.help === 'unavailable' ? 'unknown' : failure.help,
      detail: known
        ? failure.message
        : $localize`:@@tv.apps.reorder-failed:Não foi possível salvar a nova ordem. Ela voltou ao que era.`,
      retry:
        RETRYABLE_FAILURES.has(failure.kind) && this.host.canEditShortcuts()
          ? this.guardRetry(
              () => this.host.reorder(ids),
              () => this.host.canEditShortcuts(),
            )
          : undefined,
    });
  }

  /**
   * A folha de ajuda é da tela do controle: uma falha que chega depois de sair dela não abre nada por cima da próxima.
   * Também não abre por cima da folha "Permissão da TV", que já diz o que fazer.
   */
  open(request: Parameters<FailureHelpService['open']>[0]): void {
    if (!this.host.started() || this.permission.current() !== null) return;
    // The advice for a TV that does not answer is about the network of the PC, which has no part here.
    const kind = request.kind === 'tv-off' && this.host.byPhone() ? 'unknown' : request.kind;
    this.help.open({ ...request, kind });
  }

  /** A ação não saiu porque a TV não está pronta: a folha de ajuda diz o motivo, com o mesmo "Tentar de Novo". */
  blocked(retry?: () => void): void {
    this.open({
      kind: this.host.offline() ? 'network' : 'unknown',
      detail: this.blockedText(),
      retry: retry ? this.guardRetry(retry) : undefined,
    });
  }

  /** Repete só se a TV e a conta ainda são as do pedido que falhou e o controle segue aberto. */
  guardRetry(retry: () => void, canRetry: () => boolean = () => this.host.canSend()): () => void {
    const epoch = this.host.begin();
    return () => {
      if (!this.host.started() || !this.host.live(epoch)) return;
      // Sem rede ou com o PC fora depois que a folha abriu: a ação sairia calada, então a folha diz o motivo.
      if (!canRetry()) {
        this.blocked();
        return;
      }
      retry();
    };
  }

  /** O motivo de uma ação que não sai: o dos botões apagados ou, com o servidor acordando (botões ativos), o dele. */
  private blockedText(): string {
    return (
      this.host.disabledReason() ??
      $localize`:@@tv.reason.app-starting:O UniOver está iniciando. Tente de novo em instantes.`
    );
  }

  /**
   * A TV ainda espera o "Permitir" na tela dela: a falha abre a folha que faz o pedido, e não a de ajuda. Quem não pode
   * pedir lê na folha de ajuda o que falta. Devolve `true` se a falha já foi explicada.
   */
  private permissionExplains(failure: TvFailure): boolean {
    if (!this.host.started() || this.host.status() !== 'permission-needed') return false;
    if (!PERMISSION_FAILURES.has(failure.kind)) return false;
    if (this.access.control()) {
      // Com uma folha de permissão já aberta (a desta TV ou a de outra) ela fica como está.
      if (this.permission.current() === null) this.host.askPermission();
    } else {
      this.open({ kind: 'unknown', detail: this.host.disabledReason() });
    }
    return true;
  }

  /**
   * O agente disse que a TV precisa do "Permitir" (`tv_permission_needed`) antes de a lista da API saber: a lista é lida na
   * hora e a folha "Permissão da TV" abre agora, sem esperar a próxima visita. Nada é pedido à TV por aqui: só o toque em
   * "Pedir Agora" faz isso. Quem só vê o controle, ou uma lista que não traz a TV, cai na folha de ajuda de sempre.
   */
  private permissionLearned(error: unknown, failure: TvFailure): boolean {
    if (!this.host.started() || !isPermissionNeeded(error) || !this.access.control()) return false;
    const epoch = this.host.begin();
    void this.permission.refresh().then(() => {
      if (!this.host.live(epoch)) return;
      if (this.permission.pending().length > 0) this.host.askPermission();
      else this.open({ kind: 'unknown', detail: failure.message });
    });
    return true;
  }
}
