import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { clockText } from '../../data/tv-types';
import { TvLivreStore } from '../data/livre-store';

/**
 * Tela "Instalação": o estado do TV Livre na TV e os passos na ordem segura: Instalar, olhar a Home na TV (Aplicar na TV, em
 * outra tela) e só então Usar Como Tela Inicial, com a opção, desligada, de desativar a tela inicial de fábrica. "Voltar ao
 * Original" é a saída e fica sempre à vista quando a TV é compatível, com uma confirmação curta antes de agir.
 */
@Component({
  selector: 'app-livre-install-tab',
  templateUrl: './livre-install-tab.html',
  styleUrl: './livre-install-tab.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LivreInstallTab {
  protected readonly store = inject(TvLivreStore);

  /** Desativar a tela inicial de fábrica junto com "Usar Como Tela Inicial": começa desligado, porque é o passo mais difícil de desfazer. */
  protected readonly disableFactory = signal(false);
  protected readonly confirmingRestore = signal(false);
  private readonly injector = inject(Injector);
  private readonly cancelButton = viewChild<ElementRef<HTMLButtonElement>>('cancelButton');
  private readonly restoreButton = viewChild<ElementRef<HTMLButtonElement>>('restoreButton');

  protected readonly idle = computed(() => this.store.canUse() && this.store.busy() === null);
  protected readonly installed = computed(() => this.store.view()?.installed === true);
  /** Falta instalar, ou há versão nova: o passo 1 é a ação principal. */
  protected readonly installFirst = computed(
    () => !this.installed() || this.store.updateAvailable(),
  );
  protected readonly installing = computed(() =>
    ['install', 'update'].includes(this.store.busy() ?? ''),
  );
  protected readonly isHome = computed(() => this.store.view()?.isHome === true);
  protected readonly factoryDisabled = computed(() => {
    const view = this.store.view();
    const factory = view?.factoryLauncher?.split('/')[0];
    return factory !== undefined && view?.disabledPackages.includes(factory) === true;
  });
  protected readonly version = computed(() => this.store.view()?.version ?? null);
  protected readonly stateTime = computed(() => clockText(this.store.view()?.stateAt ?? null));

  /** Só se define como padrão o que está instalado e ainda não é a tela inicial. */
  protected readonly canSetHome = computed(() => this.idle() && this.installed() && !this.isHome());

  protected install(): void {
    void (this.store.updateAvailable() ? this.store.update() : this.store.install());
  }

  protected setDisableFactory(event: Event): void {
    this.disableFactory.set((event.target as HTMLInputElement).checked);
  }

  protected async setHome(): Promise<void> {
    await this.store.setHome(this.disableFactory());
  }

  /** A pergunta troca o botão no mesmo lugar: o foco acompanha (para "Cancelar", o lado seguro) em vez de se perder. */
  protected askRestore(): void {
    this.confirmingRestore.set(true);
    afterNextRender(() => this.cancelButton()?.nativeElement.focus(), { injector: this.injector });
  }

  protected cancelRestore(): void {
    this.confirmingRestore.set(false);
    afterNextRender(() => this.restoreButton()?.nativeElement.focus(), { injector: this.injector });
  }

  protected async restore(): Promise<void> {
    this.confirmingRestore.set(false);
    await this.store.restore();
  }
}
