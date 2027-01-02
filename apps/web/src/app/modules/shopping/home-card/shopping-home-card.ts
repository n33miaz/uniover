import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { Skeleton } from '../../../shared/ui/skeleton/skeleton';
import { TvIcon } from '../../../shared/ui/tv-icon';
import { ShoppingActions } from '../shopping-actions';
import { parseEntry, typedQuantity } from '../shopping-entry';
import { formatQuantity } from '../shopping-format';
import { listSections, type ListRow } from '../shopping-model';
import { ShoppingSession } from '../shopping-session';

/** How many of the next items the card has. */
const NEXT = 3;

/**
 * "Compras" in its card of the home: how many items are left, the next ones in the order of the list, one touch to take one
 * off, and the field that adds. It has the session of the module while it is on the screen, so everything works without a
 * signal and goes out through the same queue.
 */
@Component({
  selector: 'app-shopping-home-card',
  imports: [Skeleton, TvIcon],
  providers: [ShoppingSession, ShoppingActions],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './shopping-home-card.css',
  template: `
    @if (session.failed()) {
      <p class="title" i18n="@@shopping.open-failed">
        Não foi possível abrir a lista neste aparelho.
      </p>
      <button type="button" class="ui-btn" (click)="session.retry()" i18n="@@shopping.open-retry">
        Tentar de Novo
      </button>
    } @else if (!known()) {
      <span appSkeleton class="wait"></span>
      <span appSkeleton class="wait key"></span>
    } @else {
      @if (rows().length > 0) {
        <p class="count">{{ count() }}</p>
        <div class="items">
          @for (row of next(); track row.item.id) {
            <button type="button" class="item" (click)="drop(row)">
              <span class="ui-visually-hidden"
                ><ng-container i18n="@@shopping.list.drop">Já Tenho</ng-container>:
              </span>
              <span class="name">{{ row.product.name }}</span>
              @if (amount(row); as amount) {
                <span class="amount"> {{ amount }}</span>
              }
            </button>
          }
        </div>
      } @else if (read()) {
        <p class="title" i18n="@@shopping.list.empty">Lista Vazia</p>
      } @else {
        <p class="title">{{ noSignal }}</p>
        <p class="text" i18n="@@home-card.shopping.unread">
          A sua lista aparece quando a internet voltar.
        </p>
      }
      <form class="add" (submit)="$event.preventDefault(); add(field)">
        <!-- The arrows move in the text here, and not the cards of the home. -->
        <input
          #field
          class="ui-input"
          name="product"
          autocomplete="off"
          maxlength="80"
          [attr.enterkeyhint]="'done'"
          placeholder="Adicionar à lista"
          i18n-placeholder="@@shopping.add.placeholder"
          aria-label="Adicionar à lista"
          i18n-aria-label="@@shopping.add.placeholder"
          (keydown.arrowLeft)="$event.stopPropagation()"
          (keydown.arrowRight)="$event.stopPropagation()"
        />
        <button
          type="submit"
          class="ui-btn"
          aria-label="Adicionar"
          i18n-aria-label="@@shopping.add.submit"
        >
          <app-tv-icon name="plus" />
        </button>
      </form>
    }
    <p class="ui-visually-hidden" role="status">{{ said() }}</p>
  `,
})
export class ShoppingHomeCard {
  protected readonly session = inject(ShoppingSession);
  private readonly actions = inject(ShoppingActions);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  protected readonly noSignal = $localize`:@@shopping.sync.offline:Sem sinal`;

  protected readonly rows = computed(() =>
    listSections(this.actions.snapshot()).flatMap((section) => section.rows),
  );
  protected readonly next = computed(() => this.rows().slice(0, NEXT));
  /** What the screen reader hears of the last touch. */
  protected readonly said = signal('');
  /** The first talk with the server is over, well or not: only then an empty list means something. */
  private readonly settled = signal(false);
  protected readonly known = computed(
    () => this.session.store() !== null && (this.rows().length > 0 || this.settled()),
  );
  /** An empty list is the one of the account: the server confirmed it, or the device has products of it. */
  protected readonly read = computed(
    () => this.session.store()?.state() === 'synced' || this.actions.snapshot().products.size > 0,
  );
  protected readonly count = computed(() => {
    const store = this.session.store();
    if (store?.notice() === 'refused')
      return $localize`:@@home-card.shopping.refused:Uma mudança não foi aceita`;
    const left = $localize`:@@shopping.hub.list-count:${this.rows().length} para comprar`;
    return store?.state() === 'offline' ? `${left} · ${this.noSignal}` : left;
  });

  constructor() {
    effect((onCleanup) => {
      const store = this.session.store();
      this.settled.set(false);
      if (!store) return;
      let here = true;
      onCleanup(() => (here = false));
      void store.settled().then(() => here && this.settled.set(true));
    });
  }

  protected amount({ item, product }: ListRow): string | null {
    return item.quantity !== 1 || product.unit ? formatQuantity(item.quantity, product.unit) : null;
  }

  /** The line leaves with the focus in it: the next one takes it, or the field. */
  protected async drop(row: ListRow): Promise<void> {
    await this.actions.dropFromList(row);
    const name = row.product.name;
    this.said.set($localize`:@@home-card.shopping.dropped:${name}:name: saiu da lista`);
    afterNextRender(
      () => {
        if (this.host.ownerDocument.activeElement !== this.host.ownerDocument.body) return;
        this.host.querySelector<HTMLElement>('.item, input')?.focus();
      },
      { injector: this.injector },
    );
  }

  protected async add(field: HTMLInputElement): Promise<void> {
    const entry = parseEntry(field.value, this.actions.entryCategory);
    if (!entry) return;
    field.value = '';
    await this.actions.addToList(entry.name, typedQuantity(entry));
    const name = entry.name;
    this.said.set($localize`:@@home-card.shopping.added:${name}:name: entrou na lista`);
  }
}
