import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { ShoppingPeopleApi, type ShoppingListChoice } from './shopping-people-api';
import { ShoppingSession } from './shopping-session';

/** Which list is open, for who has more than one: the own list and the ones a family gives. */
@Component({
  selector: 'app-shopping-list-switch',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    /* No box of its own: with nothing to draw it is no item of the column and adds no gap. */
    :host {
      display: contents;
    }

    .lists {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-2);
    }
  `,
  template: `
    @if (lists().length > 1) {
      <div class="lists" role="group" aria-label="Listas" i18n-aria-label="@@shopping.lists.label">
        @for (list of lists(); track list.holderId) {
          <button
            type="button"
            class="ui-btn"
            [class.primary]="list.open"
            [attr.aria-pressed]="list.open"
            [disabled]="busy()"
            (click)="choose(list)"
          >
            @if (list.holderId === null) {
              <ng-container i18n="@@shopping.lists.own">Minha Lista</ng-container>
            } @else {
              <ng-container i18n="@@shopping.lists.of">Lista de {{ list.name }}</ng-container>
            }
          </button>
        }
      </div>
    }
    @if (notice(); as text) {
      <p class="ui-notice warn" role="alert">{{ text }}</p>
    }
  `,
})
export class ShoppingListSwitch {
  private readonly api = inject(ShoppingPeopleApi);
  private readonly session = inject(ShoppingSession);
  protected readonly lists = signal<readonly ShoppingListChoice[]>([]);
  protected readonly busy = signal(false);
  protected readonly notice = signal<string | null>(null);

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      this.lists.set(await this.api.lists());
    } catch {
      // Without the answer the screen goes on with the open list.
    }
  }

  protected async choose(list: ShoppingListChoice): Promise<void> {
    const store = this.session.store();
    if (!store || list.open || this.busy()) return;
    this.busy.set(true);
    this.notice.set(null);
    try {
      // A change made for a received list is refused once another one is open: it goes first.
      await store.sync();
      await store.settled();
      if (store.pendingCount() > 0) {
        this.notice.set(
          $localize`:@@shopping.lists.pending:Ainda há mudanças esperando envio. Tente de novo em instantes.`,
        );
        return;
      }
      await this.api.openList(list.holderId);
      await store.sync();
      await this.load();
    } catch {
      this.notice.set(
        $localize`:@@shopping.lists.failed:Não deu para trocar de lista. Tente de novo.`,
      );
    } finally {
      this.busy.set(false);
    }
  }
}
