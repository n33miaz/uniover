import { Component, Injectable, computed, inject } from '@angular/core';
import { Subject } from 'rxjs';
import { PressFx } from '../../../shared/ui/press-fx';
import { TvIcon } from '../../../shared/ui/tv-icon';
import { TvInputs } from '../data/tv-inputs';
import { TvStore } from '../data/tv-store';

/** O pedido da folha de entradas, que é da página: leva o botão tocado, para o foco voltar a ele. */
@Injectable({ providedIn: 'root' })
export class InputSheetRequest {
  readonly asked = new Subject<HTMLElement>();
}

/**
 * O botão Entradas do controle, no meio da fileira do mudo e do Teclado (`BottomKeys`). O texto é sempre o mesmo; onde a TV
 * não lista as entradas ele manda a tecla de antes, e o nome acessível e a dica dizem que abre o menu dela.
 */
@Component({
  selector: 'app-tv-input-button',
  imports: [PressFx, TvIcon],
  template: `
    @if (inputs.listable() || inputs.menuKey()) {
      <button
        #button
        type="button"
        appPressFx="pop"
        [attr.aria-haspopup]="inputs.listable() ? 'dialog' : null"
        [attr.aria-label]="menuName()"
        [attr.title]="menuName()"
        [disabled]="!store.keysLive()"
        (click)="open(button)"
      >
        <app-tv-icon name="input" />
        <span i18n="@@tv.inputs.button">Entradas</span>
      </button>
    }
  `,
  styleUrl: './input-button.css',
})
export class InputButton {
  protected readonly inputs = inject(TvInputs);
  protected readonly store = inject(TvStore);
  private readonly request = inject(InputSheetRequest);

  /** Só onde o toque abre o menu da própria TV; com a lista basta o texto do botão. */
  protected readonly menuName = computed(() =>
    this.inputs.listable()
      ? null
      : $localize`:@@tv.inputs.button-menu:Entradas: abrir o menu da TV`,
  );

  protected open(button: HTMLElement): void {
    if (this.inputs.listable()) this.request.asked.next(button);
    else void this.store.sendKey('INPUT');
  }
}
