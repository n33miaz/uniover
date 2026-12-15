import {
  Component,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { ApiProblem, isStepUpRequired, problemOf } from '../../core/auth/api-problem';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { ConnectivityService } from '../../core/connectivity/connectivity.service';
import { leaveDialog, onDialogBackdropClick } from '../../shared/ui/dialog-motion';
import { type ApprovedPc, DevicesApi } from './devices-api';
import { MAX_TV_NICKNAME, formatCodeInput, isValidTvNickname, normalizeCode } from './pairing-code';

/** A ação que a API aceita confirmar com a senha: aprovar o pareamento do próprio PC. */
export const PAIR_SELF_ACTION = 'devices.pair-self';

/**
 * Folha do CONVIDADO que tem a TV ou o controle do PC: aprova o PC dele. Pede o código que o PC mostrou (já vem
 * preenchido quando a pessoa chegou pelo botão "Aprovar neste computador"), o nome da TV (só com a TV) e a senha de novo
 * (o passo forte de quem não tem passkey, que vale poucos minutos). Com a TV, ela nasce só para esta conta, nunca como a
 * padrão; sem a TV (só o controle do PC) o computador é pareado sem criar TV. O administrador vê e revoga em Ajustes. Sem
 * escolha de pessoas: isso é do administrador.
 */
@Component({
  selector: 'app-guest-pair-sheet',
  templateUrl: './guest-pair-sheet.html',
  styleUrl: './pair-sheet.css',
})
export class GuestPairSheet {
  private readonly api = inject(DevicesApi);
  private readonly auth = inject(AuthService);
  private readonly authApi = inject(AuthApi);
  private readonly connectivity = inject(ConnectivityService);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  readonly initialCode = input('');
  /** A pessoa tem a TV: o PC vira a TV própria dela e a folha pergunta o nome. Sem ela, só o controle do PC. */
  readonly withTv = input(true);
  readonly done = output<ApprovedPc>();
  readonly closed = output<void>();

  protected readonly maxName = MAX_TV_NICKNAME;
  protected readonly code = linkedSignal(() => formatCodeInput(this.initialCode()));
  /** Como a TV se chama para quem a usa; em branco, ela é só "TV". */
  protected readonly tvName = signal('');
  protected readonly password = signal('');
  protected readonly busy = signal(false);
  protected readonly leaving = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly online = this.connectivity.online;
  protected readonly normalized = computed(() => normalizeCode(this.code()));
  protected readonly nameValid = computed(() => isValidTvNickname(this.tvName()));
  protected readonly canApprove = computed(
    () =>
      this.online() &&
      !this.busy() &&
      !this.leaving() &&
      this.normalized() !== null &&
      (this.nameValid() || !this.withTv()) &&
      this.password().length > 0,
  );

  constructor() {
    afterNextRender(() => {
      // showModal prende o foco na folha, deixa o resto da tela inerte e trata o Esc.
      const dialog = this.dialog().nativeElement;
      dialog.showModal();
      onDialogBackdropClick(dialog, () => this.cancel());
    });
  }

  protected onCodeInput(event: Event): void {
    const field = event.target as HTMLInputElement;
    const formatted = formatCodeInput(field.value);
    field.value = formatted;
    this.code.set(formatted);
    this.error.set(null);
  }

  protected onNameInput(event: Event): void {
    this.tvName.set((event.target as HTMLInputElement).value);
    this.error.set(null);
  }

  protected onPasswordInput(event: Event): void {
    this.password.set((event.target as HTMLInputElement).value);
    this.error.set(null);
  }

  protected cancel(event?: Event): void {
    event?.preventDefault(); // quem tira a folha do DOM é a página; evita o fechamento duplo do navegador
    if (!this.busy()) this.leave();
  }

  protected async approve(event: Event): Promise<void> {
    event.preventDefault();
    const code = this.normalized();
    if (!code || !this.canApprove()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      // Primeiro a senha (vale poucos minutos, só nesta sessão); depois a aprovação, que a API só aceita com ela.
      await this.auth.authorized(
        (token) => this.authApi.stepUpWithPassword(token, PAIR_SELF_ACTION, this.password()),
        { stepUp: false },
      );
      const pc = await this.api.approveOwn(
        code,
        this.withTv() ? this.tvName().trim() || null : null,
      );
      this.password.set('');
      this.leaving.set(true);
      leaveDialog(this.dialog().nativeElement, () => this.done.emit(pc));
    } catch (error) {
      this.error.set(this.errorText(problemOf(error)));
    } finally {
      this.busy.set(false);
    }
  }

  private leave(): void {
    if (this.leaving()) return;
    this.leaving.set(true);
    leaveDialog(this.dialog().nativeElement, () => this.closed.emit());
  }

  private errorText(problem: ApiProblem | null): string {
    if (problem?.kind === 'invalid-password') {
      return $localize`:@@devices.guest-pair.error.password:Senha incorreta. Confira e tente de novo.`;
    }
    if (problem?.kind === 'guest-agent-limit') {
      return $localize`:@@devices.guest-pair.error.limit:Você já tem o máximo de computadores conectados. Peça ao administrador para tirar o acesso de um.`;
    }
    if (problem && isStepUpRequired(problem)) {
      return $localize`:@@devices.guest-pair.error.unconfirmed:A senha não foi confirmada. Nada foi conectado.`;
    }
    if (problem?.status === 404) {
      return $localize`:@@devices.guest-pair.error.not-found:Código inválido ou vencido. Confira o que o PC mostra e tente de novo.`;
    }
    if (problem?.status === 429) {
      const seconds = problem.retryAfterSeconds;
      return seconds
        ? $localize`:@@devices.guest-pair.error.rate-limited-seconds:Muitas tentativas seguidas. Tente de novo em ${seconds}:seconds: s.`
        : $localize`:@@devices.guest-pair.error.rate-limited:Muitas tentativas seguidas. Espere um pouco e tente de novo.`;
    }
    if (problem?.status === 400) {
      return $localize`:@@devices.guest-pair.error.invalid:Confira o código e o nome da TV (letras, números, espaço e . _ ( ) -).`;
    }
    if (problem?.isNetwork) {
      return $localize`:@@devices.guest-pair.error.network:Sem conexão. Tente de novo.`;
    }
    return $localize`:@@devices.guest-pair.error.failed:Não foi possível aprovar agora. Tente de novo.`;
  }
}
