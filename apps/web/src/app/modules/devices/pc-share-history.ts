import {
  Component,
  ElementRef,
  afterNextRender,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { pcActionLabel } from '../../core/audit/pc-action-labels';
import {
  closeDialog,
  leaveDialog,
  onDialogBackdropClick,
  restoreDialogFocus,
} from '../../shared/ui/dialog-motion';
import { LoadingFrame } from '../../shared/ui/skeleton/loading-frame';
import { Skeleton } from '../../shared/ui/skeleton/skeleton';
import { type PcHistoryItem, PcShareApi } from './pc-share-api';

/**
 * O que aconteceu com o compartilhamento de um computador e o que as outras pessoas fizeram nele, com os nomes da página de
 * Atividades. Só é lido quando a pessoa abre a folha.
 */
@Component({
  selector: 'app-pc-share-history',
  imports: [LoadingFrame, Skeleton],
  styleUrl: './pc-share-history.css',
  template: `
    <dialog
      #dialog
      class="sheet ui-dialog"
      aria-labelledby="pc-share-history"
      (cancel)="close($event)"
    >
      <span class="grabber" aria-hidden="true"></span>
      <h2
        #heading
        id="pc-share-history"
        class="sheet-title"
        tabindex="-1"
        i18n="@@devices.share.history"
      >
        Histórico de {{ name() }}
      </h2>
      @if (failed()) {
        <p class="ui-notice warn" role="alert" i18n="@@devices.share.history-failed">
          Não deu para ver o histórico.
        </p>
        <button type="button" class="ui-btn block" (click)="load()" i18n="@@devices.share.retry">
          Tentar de Novo
        </button>
      } @else if (items(); as steps) {
        @if (steps.length > 0) {
          <ul class="ui-group">
            @for (step of steps; track $index) {
              <li class="ui-row">
                <span class="ui-row-text">
                  <span class="ui-row-title">{{ title(step) }}</span>
                  <span class="ui-row-sub">{{ who(step.displayName) }} · {{ when(step) }}</span>
                </span>
              </li>
            }
          </ul>
        } @else {
          <p class="sheet-note" i18n="@@devices.share.history-empty">Nada ainda.</p>
        }
      } @else {
        <app-loading-frame
          label="Carregando…"
          i18n-label="@@devices.share.loading"
          [reload]="false"
          (retried)="load()"
        >
          <span appSkeleton class="bone"></span>
        </app-loading-frame>
      }
      <button type="button" class="ui-btn block" (click)="close()" i18n="@@devices.log.close">
        Fechar
      </button>
    </dialog>
  `,
})
export class PcShareHistory {
  private readonly api = inject(PcShareApi);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private readonly heading = viewChild.required<ElementRef<HTMLElement>>('heading');
  private readonly dates = new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
  });
  private opener: Element | null = null;
  /** O pedido de agora: a resposta de um anterior não toca mais na lista. */
  private order = 0;

  readonly pcId = input.required<string>();
  readonly name = input.required<string>();
  readonly closed = output<void>();

  protected readonly failed = signal(false);
  /** `null` enquanto a lista não chegou. */
  protected readonly items = signal<readonly PcHistoryItem[] | null>(null);

  constructor() {
    afterNextRender(() => {
      const dialog = this.dialog().nativeElement;
      this.opener = document.activeElement;
      dialog.showModal();
      this.heading().nativeElement.focus();
      onDialogBackdropClick(dialog, () => this.close());
      void this.load();
    });
  }

  protected close(event?: Event): void {
    event?.preventDefault();
    const dialog = this.dialog().nativeElement;
    leaveDialog(dialog, () => {
      closeDialog(dialog);
      restoreDialogFocus(this.opener);
      this.closed.emit();
    });
  }

  protected async load(): Promise<void> {
    const order = ++this.order;
    this.failed.set(false);
    try {
      const items = await this.api.history(this.pcId());
      if (order === this.order) this.items.set(items);
    } catch {
      if (order === this.order) this.failed.set(true);
    }
  }

  protected title(step: PcHistoryItem): string {
    const action =
      pcActionLabel(step.action) ?? $localize`:@@settings.audit.action.other:Outra ação`;
    return step.memberId === null ? action : `${action}: ${this.who(step.memberName)}`;
  }

  protected who(name: string | null): string {
    return name || $localize`:@@devices.share.no-name:Conta sem nome`;
  }

  protected when(step: PcHistoryItem): string {
    return this.dates.format(new Date(step.at));
  }
}
