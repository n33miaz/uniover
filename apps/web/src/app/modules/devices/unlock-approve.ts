import { Component, computed, inject, input, signal } from '@angular/core';
import { ApiProblem, isStepUpRequired, problemOf } from '../../core/auth/api-problem';
import { createCountdown, describeWait } from '../../core/auth/countdown';
import { StepUpService } from '../../core/auth/step-up/step-up.service';
import { DevicesApi } from './devices-api';

/** A API não manda `Retry-After` no limite dela: a janela é de um minuto. */
const DEFAULT_WAIT_SECONDS = 60;

/** Botão que aprova agir na tela de bloqueio (ADR 0042). Só guarda na tela a contagem de conexões. */
@Component({
  selector: 'app-unlock-approve',
  templateUrl: './unlock-approve.html',
  styleUrl: './unlock-approve.css',
})
export class UnlockApprove {
  private readonly api = inject(DevicesApi);
  private readonly stepUp = inject(StepUpService);
  private readonly countdown = createCountdown();

  readonly agentId = input.required<string>();
  /** O nome do PC, para o leitor de tela distinguir os botões quando a lista tem mais de um. */
  readonly name = input<string | null>(null);
  /** Falso tira só o botão: a aprovação em andamento termina e mostra o resultado. */
  readonly available = input(true);

  protected readonly busy = signal(false);
  /** 404: a rota não existe ou o PC não é desta conta. */
  protected readonly gone = signal(false);
  private readonly opened = signal(0);
  private readonly refusal = signal<string | null>(null);
  private readonly wait = signal(0);
  protected readonly waiting = computed(() => this.countdown.remaining() > 0);
  protected readonly error = computed(() => {
    if (this.waiting()) {
      const wait = describeWait(this.wait());
      return $localize`:@@devices.unlock-approve.wait:Muitas tentativas. Espere ${wait}:wait: para tentar de novo.`;
    }
    return this.refusal();
  });
  protected readonly done = computed(() => {
    const count = this.opened();
    if (count === 0) return null;
    return count === 1
      ? $localize`:@@devices.unlock-approve.one:1 conexão aberta.`
      : $localize`:@@devices.unlock-approve.many:${count}:count: conexões abertas.`;
  });

  protected readonly label = computed(() => {
    const name = this.name();
    return name === null
      ? null
      : $localize`:@@devices.unlock-approve.label:Liberar Tela de Bloqueio de ${name}:name:`;
  });
  protected readonly shown = computed(
    () => !this.gone() && (this.available() || this.busy() || !!this.error() || !!this.done()),
  );

  protected async approve(): Promise<void> {
    if (this.busy() || this.waiting()) return;
    this.busy.set(true);
    this.opened.set(0);
    this.refusal.set(null);
    try {
      if (await this.stepUp.confirm('devices.pc-unlock')) {
        this.opened.set(await this.api.approveUnlock(this.agentId()));
      }
    } catch (error) {
      this.refuse(problemOf(error));
    } finally {
      this.busy.set(false);
    }
  }

  private refuse(problem: ApiProblem | null): void {
    if (problem?.status === 404) return this.gone.set(true);
    if (problem?.status === 429) {
      const seconds = problem.retryAfterSeconds ?? DEFAULT_WAIT_SECONDS;
      this.wait.set(seconds);
      return this.countdown.start(seconds);
    }
    this.refusal.set(refusalText(problem));
  }
}

function refusalText(problem: ApiProblem | null): string {
  if (problem?.isNetwork) {
    return $localize`:@@devices.unlock-approve.network:Sem resposta. Confira a conexão e tente de novo.`;
  }
  if (problem && isStepUpRequired(problem)) {
    return $localize`:@@devices.unlock-approve.step-up:A confirmação não valeu. Confirme de novo.`;
  }
  if (problem?.status === 403) {
    return $localize`:@@devices.unlock-approve.forbidden:Esta conta não tem acesso ao controle do PC.`;
  }
  switch (problem?.kind) {
    case 'unlock-in-progress':
      return $localize`:@@devices.unlock-approve.busy:Já há uma liberação em andamento neste PC.`;
    case 'unlock-key-unknown':
      return $localize`:@@devices.unlock-approve.key:Este PC não aceita a chave atual. Atualize a trava dele.`;
    case 'unlock-codes-missing':
      return $localize`:@@devices.unlock-approve.codes:O PC não enviou o código da tela de bloqueio.`;
    case 'unlock-not-opened':
      return $localize`:@@devices.unlock-approve.not-opened:O PC não liberou a tela de bloqueio.`;
    case 'agent-offline':
      return $localize`:@@devices.unlock-approve.offline:O PC não está conectado agora.`;
    case 'agent-outdated':
      return $localize`:@@devices.unlock-approve.outdated:Atualize o programa neste PC.`;
    case 'agent-timeout':
      return $localize`:@@devices.unlock-approve.timeout:O PC não respondeu a tempo.`;
    case 'command-failed':
      return $localize`:@@devices.unlock-approve.command:O PC não conseguiu atender o pedido.`;
    default:
      return $localize`:@@devices.unlock-approve.failed:Não foi possível liberar agora. Tente de novo.`;
  }
}
