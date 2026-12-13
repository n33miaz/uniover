import { Component, computed, inject } from '@angular/core';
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
        (retry)="help.retry()"
        (closed)="help.close()"
      />
    }
  `,
})
export class FailureHelpHost {
  protected readonly help = inject(FailureHelpService);
  /** Uma folha nova a cada falha (o `track` é a chave da falha): quem falha de novo depois de "Tentar de Novo" a reabre. */
  protected readonly views = computed(() => {
    const view = this.help.view();
    return view ? [view] : [];
  });
}
