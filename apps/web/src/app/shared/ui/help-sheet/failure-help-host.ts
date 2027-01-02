import { Component, DestroyRef, computed, inject } from '@angular/core';
import { NavigationEnd, NavigationStart, Router } from '@angular/router';
import { FailureHelpService } from './failure-help.service';
import { HelpSheet } from './help-sheet';

/**
 * Hospeda a folha de ajuda na raiz do app: qualquer tela que falhe abre a mesma folha, e ela aparece por cima do que
 * estiver aberto (é um diálogo modal). Sem falha pendente não desenha nada.
 */
@Component({
  selector: 'app-failure-help',
  imports: [HelpSheet],
  template: `
    @for (view of views(); track view.key) {
      <app-help-sheet
        [help]="view.help"
        [canRetry]="view.canRetry"
        [opener]="help.opener"
        [ended]="view.ended"
        (retry)="help.retry(view.key)"
        (closed)="help.close(view.key)"
      />
    }
  `,
})
export class FailureHelpHost {
  protected readonly help = inject(FailureHelpService);

  constructor() {
    // Mudar de tela deixa a folha de ajuda para trás: ela falava da tela anterior e "Tentar de Novo" agiria fora dela.
    const subscription = inject(Router).events.subscribe((event) => {
      // Também ao fim: uma falha que se resolve no meio da troca abre a folha depois do primeiro fechamento.
      if (event instanceof NavigationStart || event instanceof NavigationEnd) this.help.close();
    });
    inject(DestroyRef).onDestroy(() => subscription.unsubscribe());
  }
  /** Uma folha nova a cada falha (o `track` é a chave da falha): quem falha de novo depois de "Tentar de Novo" a reabre. */
  protected readonly views = computed(() => {
    const view = this.help.view();
    return view ? [view] : [];
  });
}
