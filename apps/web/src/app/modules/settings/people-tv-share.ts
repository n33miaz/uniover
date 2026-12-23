import { Component, input, model, output } from '@angular/core';
import { AccountTv } from './people-api';

/**
 * "Compartilhar a minha TV" no convite: um interruptor com uma TV, uma lista com várias. Só mostra as TVs que recebe
 * (quem o hospeda passa apenas as da conta que convida); sem nenhuma, não ocupa espaço.
 */
@Component({
  selector: 'app-people-tv-share',
  templateUrl: './people-tv-share.html',
  styleUrl: './people-tv-share.css',
})
export class PeopleTvShare {
  readonly tvs = input.required<readonly AccountTv[]>();
  /** As ids marcadas, em duas vias. */
  readonly shared = model.required<readonly string[]>();
  /** A lista de TVs não pôde ser lida: a tela diz isso em vez de esconder a escolha. */
  readonly failed = input(false);
  readonly retried = output<void>();

  protected toggle(id: string, event: Event): void {
    const on = (event.target as HTMLInputElement).checked;
    const others = this.shared().filter((item) => item !== id);
    this.shared.set(on ? [...others, id] : others);
  }
}
