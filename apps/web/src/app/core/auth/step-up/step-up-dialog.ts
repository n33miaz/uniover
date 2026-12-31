import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  viewChild,
} from '@angular/core';
import { SessionState } from '../../session/session-state';
import { onDialogBackdropClick } from '../../../shared/ui/dialog-motion';
import { StepUpError, StepUpService } from './step-up.service';

/** Texto de cada ação perigosa conhecida; o que não está aqui recebe uma frase genérica. */
export function actionLabel(action: string | null): string {
  switch (action) {
    case 'devices.pc-power':
      return $localize`:@@auth.step-up.action.pc-power:desligar ou reiniciar o PC, ou encerrar a sessão do Windows`;
    case 'devices.pc-files':
      return $localize`:@@auth.step-up.action.pc-files:ver e trocar arquivos com o PC`;
    case 'devices.pc-remote':
      return $localize`:@@auth.step-up.action.pc-remote:acessar o PC por outra rede`;
    case 'devices.pair-approve':
      return $localize`:@@auth.step-up.action.pair-approve:aprovar o pareamento de um aparelho`;
    case 'identity.passkey-remove':
      return $localize`:@@auth.step-up.action.passkey-remove:remover uma passkey`;
    case 'identity.guest-invite':
      return $localize`:@@auth.step-up.action.guest-invite:criar um convite de convidado`;
    case 'identity.household-invite':
      return $localize`:@@auth.step-up.action.household-invite:criar um convite para a família`;
    case 'identity.household-manage':
      return $localize`:@@auth.step-up.action.household-manage:mudar ou apagar a família`;
    case 'identity.password-change':
      return $localize`:@@auth.step-up.action.password-change:trocar a senha`;
    case 'devices.agent-maintenance':
      return $localize`:@@auth.step-up.action.agent-maintenance:atualizar ou reiniciar um computador à distância`;
    case 'tv.bind-agent':
      return $localize`:@@auth.step-up.action.tv-bind-agent:conectar um computador`;
    case 'identity.permissions-change':
      return $localize`:@@auth.step-up.action.permissions-change:mudar as permissões de uma pessoa`;
    case 'identity.people-manager-change':
      return $localize`:@@auth.step-up.action.people-manager-change:mudar quem administra as pessoas`;
    case 'identity.qr-login-approve':
      return $localize`:@@auth.step-up.action.qr-login-approve:liberar a entrada de um computador`;
    case 'devices.pc-unlock':
      return $localize`:@@auth.step-up.action.pc-unlock:liberar a tela de bloqueio de um computador`;
    case 'devices.pc-prelogon':
      return $localize`:@@auth.step-up.action.pc-prelogon:abrir a tela de entrada do Windows de um computador`;
    case 'devices.pair-self':
      return $localize`:@@auth.step-up.action.pair-self:conectar o seu computador`;
    case 'identity.system-settings-change':
      return $localize`:@@auth.step-up.action.system-settings-change:mudar as configurações do sistema`;
    case 'identity.factor-manage':
      return $localize`:@@auth.step-up.action.factor-manage:configurar o autenticador`;
    case 'identity.password-recovery':
      return $localize`:@@auth.step-up.action.password-recovery:recuperar a senha`;
    default:
      return $localize`:@@auth.step-up.action.generic:fazer uma ação protegida`;
  }
}

/**
 * Título do diálogo. Quase toda ação usa o mesmo ("Confirmar com Passkey"); mudar permissões diz o que está sendo
 * confirmado, porque amplia o que uma pessoa pode fazer e merece o aviso já no título.
 */
export function actionTitle(action: string | null): string {
  switch (action) {
    case 'identity.permissions-change':
      return $localize`:@@auth.step-up.title.permissions-change:Confirmar a Mudança de Permissões`;
    default:
      return $localize`:@@auth.step-up.title:Confirmar com Passkey`;
  }
}

function errorText(error: StepUpError): string {
  switch (error) {
    case 'cancelled':
      return $localize`:@@auth.step-up.error.cancelled:A confirmação foi cancelada ou demorou demais. Tente de novo.`;
    case 'refused':
      return $localize`:@@auth.step-up.error.refused:A passkey não foi aceita. Tente de novo.`;
    case 'network':
      return $localize`:@@auth.step-up.error.network:Sem conexão com o servidor. Verifique a rede e tente de novo.`;
    default:
      return $localize`:@@auth.step-up.error.failed:Não foi possível confirmar agora. Tente de novo.`;
  }
}

/**
 * O foco inicial fica em "Cancelar". Quando é preciso cadastrar uma passkey, o foco passa para o campo de senha.
 */
@Component({
  selector: 'app-step-up-dialog',
  templateUrl: './step-up-dialog.html',
  styleUrl: './step-up-dialog.css',
})
export class StepUpDialog {
  protected readonly service = inject(StepUpService);
  protected readonly isGuest = inject(SessionState).isGuest;
  private readonly injector = inject(Injector);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private readonly passwordField = viewChild<ElementRef<HTMLInputElement>>('passwordField');
  private readonly primaryAction = viewChild<ElementRef<HTMLButtonElement>>('primaryAction');

  protected readonly action = computed(() => actionLabel(this.service.action()));
  protected readonly title = computed(() => actionTitle(this.service.action()));
  protected readonly errorMessage = computed(() => {
    const error = this.service.error();
    return error ? errorText(error) : null;
  });

  constructor() {
    // showModal prende o foco no diálogo, deixa o resto da tela inerte e trata o Esc.
    afterNextRender(() => {
      const dialog = this.dialog().nativeElement;
      dialog.showModal();
      // Cancelar pelo fundo segue o mesmo caminho seguro da tecla Esc.
      onDialogBackdropClick(dialog, () => this.cancel());
    });

    // Só quando o formulário de cadastro sai do DOM o foco precisa voltar para a ação do diálogo.
    let wasRegistering = false;
    effect(() => {
      const phase = this.service.phase();
      if (phase === 'registration' || phase === 'registering') {
        wasRegistering = true;
        return;
      }
      if (!wasRegistering || (phase !== 'no-passkey' && phase !== 'ready')) return;
      wasRegistering = false;
      afterNextRender(
        () => {
          const dialog = this.dialog().nativeElement;
          if (!dialog.open || dialog.contains(dialog.ownerDocument.activeElement)) return;
          this.primaryAction()?.nativeElement.focus();
        },
        { injector: this.injector },
      );
    });
  }

  protected openRegistration(): void {
    this.service.startRegistration();
    afterNextRender(() => this.passwordField()?.nativeElement.focus(), { injector: this.injector });
  }

  protected register(event: Event, passwordField: HTMLInputElement): void {
    event.preventDefault();
    const password = passwordField.value;
    passwordField.value = '';
    void this.service.register(password);
  }

  protected onCancel(event: Event): void {
    event.preventDefault(); // o serviço tira o diálogo do DOM; evita o fechamento duplo do navegador
    this.cancel();
  }

  private cancel(): void {
    switch (this.service.phase()) {
      case 'registration':
      case 'registering':
        this.service.cancelRegistration();
        break;
      default:
        this.service.cancel();
    }
  }
}
