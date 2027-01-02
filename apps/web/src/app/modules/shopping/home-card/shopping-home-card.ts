import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  EnvironmentInjector,
  InjectionToken,
  Injector,
  Provider,
  afterNextRender,
  computed,
  createEnvironmentInjector,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { AccountScope } from '../../../core/session/account-scope';
import { TvIcon } from '../../../shared/ui/tv-icon';
import { ShoppingActions } from '../shopping-actions';
import { parseEntry, typedQuantity } from '../shopping-entry';
import { formatQuantity } from '../shopping-format';
import { emptySnapshot, listSections, type ListRow } from '../shopping-model';
import { ShoppingSession } from '../shopping-session';

/** How many of the next items the card has. */
const NEXT = 3;

/** What the card opens when it comes to the front, and closes when it leaves. */
export const SHOPPING_CARD_SESSION = new InjectionToken<Provider[]>('SHOPPING_CARD_SESSION', {
  providedIn: 'root',
  factory: () => [ShoppingSession, ShoppingActions],
});

interface OpenList {
  readonly account: string | null;
  readonly session: ShoppingSession;
  readonly actions: ShoppingActions;
}

/**
 * "Compras" in its card of the home: how many items are left, the next ones in the order of the list, one touch to take one
 * off, and the field that adds. It has the session of the module, so everything works without a signal and goes out through
 * the same queue. That session talks to the server by itself, so it is open only while the card is the one in front; after
 * that the card stays drawn with what it last had.
 */
@Component({
  selector: 'app-shopping-home-card',
  imports: [TvIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './shopping-home-card.css',
  template: `
    @if (list()?.session?.failed()) {
      <div class="calm">
        <p class="title" i18n="@@shopping.open-failed">
          Não foi possível abrir a lista neste aparelho.
        </p>
        <button
          type="button"
          class="ui-btn secondary"
          (click)="list()?.session?.retry()"
          i18n="@@shopping.open-retry"
        >
          Tentar de Novo
        </button>
      </div>
    } @else if (!known()) {
      <div class="box" aria-hidden="true">
        <span class="ui-skeleton"></span>
        <span class="ui-skeleton"></span>
      </div>
    } @else {
      <div class="box">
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
          <div class="calm"><p class="title" i18n="@@shopping.list.empty">Lista Vazia</p></div>
        } @else {
          <div class="calm">
            <p class="title">{{ noSignal }}</p>
            <p class="text" i18n="@@home-card.shopping.unread">
              A sua lista aparece quando a internet voltar.
            </p>
          </div>
        }
        <form class="add" (submit)="$event.preventDefault(); add(field)">
          <!-- The arrows move in the text here, and not the cards of the home. -->
          <input
            #field
            class="ui-input"
            name="product"
            autocomplete="off"
            maxlength="80"
            [value]="typed()"
            (input)="typed.set(field.value)"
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
            class="ui-btn secondary"
            aria-label="Adicionar"
            i18n-aria-label="@@shopping.add.submit"
          >
            <app-tv-icon name="plus" />
          </button>
        </form>
      </div>
    }
    <p class="ui-visually-hidden" role="status">{{ said() }}</p>
  `,
})
export class ShoppingHomeCard {
  /** This is the card in front. The home tells it. */
  readonly current = input(false);

  private readonly account = inject(AccountScope).id;
  private readonly providers = inject(SHOPPING_CARD_SESSION);
  private readonly environment = inject(EnvironmentInjector);
  private readonly injector = inject(Injector);
  protected readonly list = signal<OpenList | null>(null);
  private readonly store = computed(() => this.list()?.session.store() ?? null);
  private readonly snapshot = computed(() => this.list()?.actions.snapshot() ?? emptySnapshot());
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  protected readonly noSignal = $localize`:@@shopping.sync.offline:Sem sinal`;

  protected readonly rows = computed(() =>
    listSections(this.snapshot()).flatMap((section) => section.rows),
  );
  protected readonly next = computed(() => this.rows().slice(0, NEXT));
  /** What is in the field: it outlives the field, which leaves while the list opens again. */
  protected readonly typed = signal('');
  /** What the screen reader hears of the last touch. */
  protected readonly said = signal('');
  /** The first talk with the server is over, well or not: only then an empty list means something. */
  private readonly settled = signal(false);
  protected readonly known = computed(
    () => this.store() !== null && (this.rows().length > 0 || this.settled()),
  );
  /** An empty list is the one of the account: the server confirmed it, or the device has products of it. */
  protected readonly read = computed(
    () => this.store()?.state() === 'synced' || this.snapshot().products.size > 0,
  );
  protected readonly count = computed(() => {
    const store = this.store();
    if (store?.notice() === 'refused')
      return $localize`:@@home-card.shopping.refused:Uma mudança não foi aceita`;
    const left = $localize`:@@shopping.hub.list-count:${this.rows().length} para comprar`;
    return store?.state() === 'offline' ? `${left} · ${this.noSignal}` : left;
  });

  /** How many changes ended in a list that the card had already left: the list open now reads them. */
  private readonly late = signal(0);
  private destroyed = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.destroyed = true));
    let typedBy = this.account();
    effect((onCleanup) => {
      const account = this.account();
      const current = this.current();
      untracked(() => {
        // Nothing of the account before stays on the screen.
        if (this.list()?.account !== account) this.list.set(null);
        if (typedBy !== account) this.typed.set('');
        typedBy = account;
        if (!current) return;
        const open = createEnvironmentInjector(this.providers, this.environment);
        onCleanup(() => open.destroy());
        const [session, actions] = [open.get(ShoppingSession), open.get(ShoppingActions)];
        this.list.set({ account, session, actions });
      });
    });
    effect((onCleanup) => {
      const store = this.store();
      this.settled.set(false);
      if (!store) return;
      let here = true;
      onCleanup(() => (here = false));
      // A talk that the card left in the middle says nothing of the list.
      void store.settled().then(() => here && this.current() && this.settled.set(true));
    });
    effect(() => {
      const store = this.store();
      if (this.late() > 0) untracked(() => void store?.takeWritten());
    });
  }

  protected amount({ item, product }: ListRow): string | null {
    return item.quantity !== 1 || product.unit ? formatQuantity(item.quantity, product.unit) : null;
  }

  /** The line leaves with the focus in it: the next one takes it, or the field. */
  protected async drop(row: ListRow): Promise<void> {
    const [account, list] = [this.account(), this.list()];
    await list?.actions.dropFromList(row);
    if (this.destroyed || this.account() !== account) return;
    this.readAgain(list);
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
    const list = this.list();
    const actions = list?.actions;
    const entry = actions && parseEntry(field.value, actions.entryCategory);
    if (!entry) return;
    const [account, text] = [this.account(), field.value];
    this.write(field, '');
    const added = await actions.addToList(entry.name, typedQuantity(entry)).catch(() => null);
    if (this.destroyed || this.account() !== account) return;
    this.readAgain(list);
    // The device did not keep it: it goes back to the field, before what was typed meanwhile.
    if (!added) return this.write(field, [text, this.typed()].filter(Boolean).join(' '));
    const name = entry.name;
    this.said.set($localize`:@@home-card.shopping.added:${name}:name: entrou na lista`);
  }

  private readAgain(writer: OpenList | null): void {
    if (this.list() !== writer) this.late.update((count) => count + 1);
  }

  private write(field: HTMLInputElement, text: string): void {
    this.typed.set(text);
    field.value = text;
  }
}
