import { NgTemplateOutlet } from '@angular/common';
import {
  AfterRenderRef,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  signal,
} from '@angular/core';
import { AppIcon } from '../../ui/app-icon';
import { LivreAppRow } from '../data/livre-config';
import { TvLivreStore } from '../data/livre-store';
import { LivrePreview } from './livre-preview';

/**
 * Tela "Home da TV": a pré-visualização fiel ao launcher e, embaixo, a lista para ESCOLHER e ORDENAR os apps. Qualquer app
 * instalado pode entrar; os de fábrica (que o launcher esconde por padrão) ficam num grupo recolhido. Sem nenhum escolhido a
 * Home mostra tudo o que não é de fábrica; com algum, só os escolhidos, na ordem daqui. Nada vai à TV até "Aplicar na TV".
 */
@Component({
  selector: 'app-livre-home-tab',
  imports: [NgTemplateOutlet, AppIcon, LivrePreview],
  templateUrl: './livre-home-tab.html',
  styleUrl: './livre-home-tab.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LivreHomeTab {
  protected readonly store = inject(TvLivreStore);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  /** O foco que ainda vai voltar no próximo desenho: só o do último toque vale. */
  private following: AfterRenderRef | null = null;
  protected readonly factoryOpen = signal(false);
  /** O app que acabou de mudar de lugar: a linha dele entra com o movimento de sempre. */
  protected readonly moved = signal<string | null>(null);

  /** Escolher e ordenar mexe na configuração, não na TV, mas só vale com a TV ao alcance. */
  protected readonly enabled = computed(() => this.store.canUse() && this.store.busy() === null);

  protected toggleFactory(): void {
    this.factoryOpen.update((open) => !open);
  }

  protected move(row: LivreAppRow, delta: -1 | 1): void {
    this.store.moveApp(row.package, delta);
    // Na ponta da lista a seta tocada se desliga: o foco vai para a outra.
    const [same, other] = delta < 0 ? ['first', 'last'] : ['last', 'first'];
    this.follow(row, [`.move:${same}-child`, `.move:${other}-child`]);
  }

  protected choose(row: LivreAppRow, chosen: boolean): void {
    this.store.setAppChosen(row.package, chosen);
    this.follow(row, ['.ui-switch']);
  }

  /**
   * A linha mudou de lugar na página, e com isso o navegador solta o foco: ele volta ao controle dela. Quem já foi para
   * outro controle antes do desenho fica nele.
   */
  private follow(row: LivreAppRow, controls: readonly string[]): void {
    this.moved.set(row.package);
    this.following?.destroy();
    this.following = afterNextRender(
      () => {
        const line = this.host.nativeElement.querySelector(`[data-package="${row.package}"]`);
        const { activeElement, body } = this.host.nativeElement.ownerDocument;
        if (activeElement && activeElement !== body && !line?.contains(activeElement)) return;
        controls
          .map((control) => line?.querySelector<HTMLElement>(`${control}:enabled`))
          .find((control) => control)
          ?.focus({ preventScroll: true });
      },
      { injector: this.injector },
    );
  }

  protected showLabel(row: LivreAppRow): string {
    const name = row.label;
    return $localize`:@@tv-livre.home.show-label:Mostrar ${name}:name: na Home`;
  }

  protected upLabel(row: LivreAppRow): string {
    const name = row.label;
    return $localize`:@@tv-livre.home.up-label:Subir ${name}:name:`;
  }

  protected downLabel(row: LivreAppRow): string {
    const name = row.label;
    return $localize`:@@tv-livre.home.down-label:Descer ${name}:name:`;
  }

  protected checked(event: Event): boolean {
    return (event.target as HTMLInputElement).checked;
  }
}
