import { DestroyRef, Directive, ElementRef, inject } from '@angular/core';
import { TvRetry } from '../data/tv-retry';
import { TvStore } from '../data/tv-store';

/**
 * Com o PC desligado, ou com a TV sem responder ao celular que a controla, nenhuma tecla teria para onde ir: todo toque num
 * botão de dentro vira um "Tentar de Novo". O clique é pego antes de chegar ao botão, então nada é enviado e nenhum painel
 * abre.
 */
@Directive({ selector: '[appPcOffPress]' })
export class PcOffPress {
  constructor() {
    const store = inject(TvStore);
    const retry = inject(TvRetry);
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const onClick = (event: Event) => {
      if (!store.tapRetries() || !(event.target as Element).closest('button')) return;
      event.preventDefault();
      event.stopPropagation();
      retry.press();
    };
    host.addEventListener('click', onClick, { capture: true });
    inject(DestroyRef).onDestroy(() =>
      host.removeEventListener('click', onClick, { capture: true }),
    );
  }
}
