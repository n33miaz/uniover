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
import type { SessionState } from '../../core/session/session-state';
import {
  closeDialog,
  leaveDialog,
  onDialogBackdropClick,
  restoreDialogFocus,
} from '../../shared/ui/dialog-motion';
import { AccountSwitch } from './account-switch';
import { type ApprovedPc, DevicesApi } from './devices-api';
import {
  MAX_TV_NICKNAME,
  deadCodeText,
  formatCodeInput,
  isValidTvNickname,
  normalizeCode,
} from './pairing-code';
import { PcOwner } from './pc-owner';

/** A ação que a API aceita confirmar com a senha: aprovar o pareamento do próprio PC. */
export const PAIR_SELF_ACTION = 'devices.pair-self';

const TV_MODULE = 'module:tv';

/** Sem saber as permissões (resposta antiga ou sem rede), vale como antes: a folha oferece a TV e a pessoa decide. */
export function hasTvModule(session: SessionState): boolean {
  return session.knownPermissions()?.includes(TV_MODULE) ?? true;
}

/** O que a folha do convidado avisa à página; serve também a quem espera o aviso da folha do administrador. */
export type GuestPairOutcome =
  | {
      readonly kind: 'approved';
      readonly name: null;
      readonly pc: ApprovedPc;
      readonly tv: boolean;
    }
  | { readonly kind: 'denied' };

/**
 * Folha do CONVIDADO: aprova o PC dele. Pede o código que o PC mostrou (já vem preenchido quando a pessoa chegou pelo
 * botão "Aprovar neste computador"), o nome da TV (só com a TV) e a senha de novo (o passo forte de quem não tem passkey,
 * que vale poucos minutos). Com a TV, ela nasce só para esta conta, nunca como a padrão; sem a TV, ou quando a pessoa diz
 * que este PC não controla uma, o computador é pareado sem criar TV. Recusar o código não pede senha. O administrador vê
 * e revoga em Ajustes. Sem escolha de pessoas: isso é do administrador.
 */
@Component({
  selector: 'app-guest-pair-sheet',
  imports: [PcOwner],
  templateUrl: './guest-pair-sheet.html',
  styleUrl: './pair-sheet.css',
})
export class GuestPairSheet {
  private readonly api = inject(DevicesApi);
  private readonly auth = inject(AuthService);
  private readonly authApi = inject(AuthApi);
  private readonly connectivity = inject(ConnectivityService);
  private readonly leavingAccount = inject(AccountSwitch).leaving;
  private readonly codeField = viewChild.required<ElementRef<HTMLInputElement>>('codeField');
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private opener: Element | null = null;

  readonly initialCode = input('');
  /** A conta tem o módulo da TV: o PC pode virar a TV própria dela e a folha pergunta o nome. */
  readonly withTv = input(true);
  readonly done = output<GuestPairOutcome>();
  readonly closed = output<void>();
  /** A conta aberta não é a da pessoa: leva o código digitado até aqui, para a folha voltar com ele. */
  readonly switchAccount = output<string>();

  protected readonly maxName = MAX_TV_NICKNAME;
  protected readonly code = linkedSignal(() => formatCodeInput(this.initialCode()));
  /** Como a TV se chama para quem a usa; em branco, ela é só "TV". */
  protected readonly tvName = signal('');
  protected readonly password = signal('');
  /** A pessoa diz que este PC não controla TV. */
  private readonly noTv = signal(false);
  protected readonly createTv = computed(() => this.withTv() && !this.noTv());
  protected readonly busy = signal(false);
  protected readonly leaving = signal(false);
  protected readonly error = signal<string | null>(null);
  /** A API não aceita mais este código: a única saída é outro. */
  protected readonly deadCode = signal(false);

  protected readonly online = this.connectivity.online;
  protected readonly normalized = computed(() => normalizeCode(this.code()));
  protected readonly nameValid = computed(() => isValidTvNickname(this.tvName()));
  protected readonly canApprove = computed(
    () =>
      this.online() &&
      !this.leavingAccount() &&
      !this.deadCode() &&
      !this.busy() &&
      !this.leaving() &&
      this.normalized() !== null &&
      (this.nameValid() || !this.createTv()) &&
      this.password().length > 0,
  );
  protected readonly canDeny = computed(
    () =>
      this.online() &&
      !this.leavingAccount() &&
      !this.busy() &&
      !this.leaving() &&
      this.normalized() !== null,
  );

  constructor() {
    afterNextRender(() => {
      // showModal prende o foco na folha, deixa o resto da tela inerte e trata o Esc.
      const dialog = this.dialog().nativeElement;
      this.opener = document.activeElement;
      dialog.showModal();
      // O primeiro foco é o código, e não a troca de conta que vem antes dele.
      this.codeField().nativeElement.focus();
      onDialogBackdropClick(dialog, () => this.cancel());
    });
  }

  protected onCodeInput(event: Event): void {
    const field = event.target as HTMLInputElement;
    const formatted = formatCodeInput(field.value);
    field.value = formatted;
    this.code.set(formatted);
    this.deadCode.set(false);
    this.error.set(null);
  }

  /** Começa de novo com o código que está agora na tela do computador. */
  protected otherCode(): void {
    this.code.set('');
    this.deadCode.set(false);
    this.error.set(null);
    this.codeField().nativeElement.focus();
  }

  protected onNameInput(event: Event): void {
    this.tvName.set((event.target as HTMLInputElement).value);
    this.error.set(null);
  }

  protected onNoTvChange(event: Event): void {
    this.noTv.set((event.target as HTMLInputElement).checked);
    this.error.set(null);
  }

  protected onPasswordInput(event: Event): void {
    this.password.set((event.target as HTMLInputElement).value);
    this.error.set(null);
  }

  protected cancel(event?: Event): void {
    event?.preventDefault(); // quem tira a folha do DOM é a página; evita o fechamento duplo do navegador
    if (!this.busy()) this.leave(() => this.closed.emit());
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
      const tv = this.createTv();
      const pc = tv
        ? await this.api.approveOwn(code, this.tvName().trim() || null)
        : await this.api.approveOwn(code, null, false);
      this.password.set('');
      this.finish({ kind: 'approved', name: null, pc, tv });
    } catch (error) {
      this.noteCode(error);
      this.error.set(
        this.errorText(
          problemOf(error),
          $localize`:@@devices.guest-pair.error.failed:Não foi possível aprovar agora. Tente de novo.`,
        ),
      );
    } finally {
      this.busy.set(false);
    }
  }

  protected async deny(): Promise<void> {
    const code = this.normalized();
    if (!code || !this.canDeny()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.api.deny(code);
      this.finish({ kind: 'denied' });
    } catch (error) {
      this.noteCode(error);
      this.error.set(
        this.errorText(
          problemOf(error),
          $localize`:@@devices.pair.error.deny-failed:Não foi possível recusar agora. Tente de novo.`,
        ),
      );
    } finally {
      this.busy.set(false);
    }
  }

  private finish(outcome: GuestPairOutcome): void {
    this.leave(() => this.done.emit(outcome));
  }

  /** Toca a descida da folha, fecha, devolve o foco e só então avisa a página. */
  private leave(then: () => void): void {
    if (this.leaving()) return;
    this.leaving.set(true);
    const dialog = this.dialog().nativeElement;
    leaveDialog(dialog, () => {
      closeDialog(dialog);
      restoreDialogFocus(this.opener);
      then();
    });
  }

  private noteCode(error: unknown): void {
    this.deadCode.set(problemOf(error)?.status === 404);
  }

  private errorText(problem: ApiProblem | null, fallback: string): string {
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
      return deadCodeText();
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
    return fallback;
  }
}
