import {
  Component,
  DestroyRef,
  ViewContainerRef,
  afterNextRender,
  inject,
  viewChild,
} from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { AppearanceService } from './core/session/appearance.service';
import { NativeShell } from './core/native/native-shell';
import { SessionNotice } from './core/session/session-notice';
import { AppIdentityNotice } from './core/pwa/app-identity-notice';
import { UpdateSkeleton } from './core/pwa/update-skeleton';
import { ThemeService } from './core/theme/theme.service';
import { FailureHelpHost } from './shared/ui/help-sheet/failure-help-host';

@Component({
  imports: [RouterOutlet, UpdateSkeleton, SessionNotice, FailureHelpHost],
  selector: 'app-root',
  template: `
    <ng-container #updateBanner></ng-container>
    <ng-container #shellUpdateBanner></ng-container>
    <app-session-notice />
    <router-outlet />
    <app-update-skeleton />
    <ng-container #identityCard></ng-container>
    <!-- Uma ação que falha abre esta folha em qualquer tela: ela explica o que houve e o que fazer. -->
    <app-failure-help />
  `,
})
export class App {
  // Instanciar aqui garante que o tema segue o sistema desde o primeiro quadro.
  protected readonly theme = inject(ThemeService);
  // Depois do ThemeService: a escolha fixa de tema do aparelho vale desde o primeiro quadro.
  private readonly appearance = inject(AppearanceService);
  private readonly updateBanner = viewChild('updateBanner', { read: ViewContainerRef });
  private readonly shellUpdateBanner = viewChild('shellUpdateBanner', { read: ViewContainerRef });
  private readonly nativeShell = inject(NativeShell);
  private readonly identityCard = viewChild('identityCard', { read: ViewContainerRef });
  private readonly identityNotice = inject(AppIdentityNotice);
  private readonly destroyRef = inject(DestroyRef);

  constructor() {
    this.appearance.restore();
    // O aviso carrega depois da primeira pintura; quem decide mostrá-lo é o PwaUpdateService (já iniciado), então uma
    // atualização detectada antes de o aviso existir aparece assim que ele nasce.
    let destroyed = false;
    this.destroyRef.onDestroy(() => (destroyed = true));
    afterNextRender(() => {
      void import('./core/pwa/update-banner')
        .then(({ UpdateBanner }) => {
          if (!destroyed) this.updateBanner()?.createComponent(UpdateBanner);
        })
        // Sem o pedaço (sem rede ou cache antigo) o app segue sem o aviso, em vez de um erro de carregamento.
        .catch(() => undefined);
      // Só dentro do app Android há um APK que pode ficar para trás.
      if (this.nativeShell.isNativeShell) {
        void import('./core/native/shell-update/shell-update-banner')
          .then(({ ShellUpdateBanner }) => {
            if (!destroyed) this.shellUpdateBanner()?.createComponent(ShellUpdateBanner);
          })
          .catch(() => undefined);
      }
      // O cartão de nome e ícone novos só é baixado quando há o que mostrar (decidido na inicialização).
      if (!this.identityNotice.pending()) return;
      void import('./core/pwa/app-identity-card')
        .then(({ AppIdentityCard }) => {
          if (!destroyed) this.identityCard()?.createComponent(AppIdentityCard);
        })
        .catch(() => undefined);
    });
  }
}
