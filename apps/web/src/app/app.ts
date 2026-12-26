import {
  Component,
  DestroyRef,
  Injector,
  Signal,
  Type,
  ViewContainerRef,
  afterNextRender,
  effect,
  inject,
  untracked,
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
    <ng-container #outdatedScreen></ng-container>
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
  private readonly outdatedScreen = viewChild('outdatedScreen', { read: ViewContainerRef });
  private readonly identityNotice = inject(AppIdentityNotice);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private destroyed = false;

  constructor() {
    this.appearance.restore();
    this.destroyRef.onDestroy(() => (this.destroyed = true));
    afterNextRender(() => {
      // Uma instalação antiga é coberta por uma tela só: os avisos esperam essa decisão, que só busca algo quando há prova.
      void this.coverOutdated().then(() => {
        effect(() => (this.identityNotice.locked() ? this.clearNotices() : this.showNotices()), {
          injector: this.injector,
        });
      });
    });
  }

  /** A tela de uma instalação com o nome antigo (ADR 0052). Só baixa o pedaço onde isso é possível. */
  private async coverOutdated(): Promise<void> {
    if (!this.nativeShell.isNativeShell && !this.identityNotice.outdatedApp) return;
    try {
      const { OutdatedInstall, OutdatedInstallScreen } =
        await import('./core/pwa/outdated-install-screen');
      if (this.destroyed) return;
      await this.injector.get(OutdatedInstall).start();
      if (!this.destroyed) this.outdatedScreen()?.createComponent(OutdatedInstallScreen);
    } catch {
      // Sem o pedaço (sem rede ou cache antigo) o app segue aberto.
    }
  }

  private clearNotices(): void {
    for (const slot of [this.updateBanner, this.shellUpdateBanner, this.identityCard]) {
      slot()?.clear();
    }
  }

  private showNotices(): void {
    // O aviso carrega depois da primeira pintura; quem decide mostrá-lo é o PwaUpdateService (já iniciado), então uma
    // atualização detectada antes de o aviso existir aparece assim que ele nasce.
    this.mount(this.updateBanner, () =>
      import('./core/pwa/update-banner').then(({ UpdateBanner }) => UpdateBanner),
    );
    // Só dentro do app Android há um APK que pode ficar para trás.
    if (this.nativeShell.isNativeShell) {
      this.mount(this.shellUpdateBanner, () =>
        import('./core/native/shell-update/shell-update-banner').then(
          ({ ShellUpdateBanner }) => ShellUpdateBanner,
        ),
      );
    }
    // O cartão de nome e ícone novos só é baixado quando há o que mostrar (decidido na inicialização).
    if (untracked(this.identityNotice.pending)) {
      this.mount(this.identityCard, () =>
        import('./core/pwa/app-identity-card').then(({ AppIdentityCard }) => AppIdentityCard),
      );
    }
  }

  private mount(
    slot: Signal<ViewContainerRef | undefined>,
    load: () => Promise<Type<unknown>>,
  ): void {
    void load()
      .then((component) => {
        const container = slot();
        if (this.destroyed || this.identityNotice.locked() || container?.length) return;
        container?.createComponent(component);
      })
      // Sem o pedaço (sem rede ou cache antigo) o app segue sem o aviso, em vez de um erro de carregamento.
      .catch(() => undefined);
  }
}
