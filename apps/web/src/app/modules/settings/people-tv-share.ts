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

  /** O que quem recebe uma TV sem computador precisa ter: a mesma frase da tela da TV. */
  protected readonly appOnlyText = $localize`:@@tv.reason.app-only:Esta TV funciona só pelo app Android, num celular na mesma rede que ela.`;

  protected toggle(id: string, event: Event): void {
    const on = (event.target as HTMLInputElement).checked;
    const others = this.shared().filter((item) => item !== id);
    this.shared.set(on ? [...others, id] : others);
  }
}
