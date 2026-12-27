import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { closeDialog, leaveDialog, onDialogBackdropClick } from '../../shared/ui/dialog-motion';
import type { PriceChange } from './shopping-actions';
import {
  CATEGORY_KEYS,
  categoryLabel,
  categoryOf,
  variantsOf,
  type CategoryKey,
} from './shopping-categories';
import { categoryDrawing, ShoppingItemIcon } from './shopping-item-icon';
import { takePayPrice } from './shopping-entry';
import { formatDay, formatMoney, moneyField } from './shopping-format';
import { parseMoney, type LastPrice, type Product } from './shopping-model';

/** O item aberto na folha: o produto e o que a linha (da lista ou da compra) tem agora. */
export interface SheetItem {
  readonly product: Product;
  readonly quantity: number;
  readonly unitPrice?: number | null;
  readonly regularPrice?: number | null;
  readonly promoNote?: string | null;
}

/**
 * Só o que a pessoa mudou: o campo que ela não tocou não volta por cima do que outra pessoa gravou enquanto a folha
 * estava aberta.
 */
export interface SheetResult {
  readonly quantity?: number;
  /** O preço com a promoção. Só no mercado. */
  readonly price?: PriceChange;
}

type PromoKind = 'off' | 'lower' | '3x2' | '2x1';

const TAKE_PAY: Record<'3x2' | '2x1', { take: number; pay: number; note: string }> = {
  '3x2': { take: 3, pay: 2, note: $localize`:@@shopping.promo.3x2:leve 3 pague 2` },
  '2x1': { take: 2, pay: 1, note: $localize`:@@shopping.promo.2x1:leve 2 pague 1` },
};

/**
 * A folha de um item: categoria e tipo com um toque, quantidade e, no mercado, o preço com a promoção. Tudo opcional:
 * fechar sem mexer não muda nada. O preço da promoção "leve 3 pague 2" é calculado aqui (o que sai por unidade), e o
 * preço da etiqueta fica guardado como o normal.
 */
@Component({
  selector: 'app-shopping-item-sheet',
  imports: [ShoppingItemIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./shopping-screen.css', './shopping-item-sheet.css'],
  templateUrl: './shopping-item-sheet.html',
})
export class ShoppingItemSheet {
  readonly item = input<SheetItem | null>(null);
  readonly mode = input<'list' | 'market'>('list');
  /** O último preço pago pelo produto, que a página já tem. Só aparece no mercado. */
  readonly lastPrice = input<LastPrice | null>(null);
  /** A pessoa escolheu outra categoria (vale na hora). */
  readonly category = output<CategoryKey>();
  /** A pessoa escolheu um tipo ("integral"): o item passa a ser outro, e a folha fecha. */
  readonly variant = output<string>();
  readonly saved = output<SheetResult>();
  /** "Tirar da Compra", só no mercado: na lista, quem tira é o "Já Tenho" da linha. */
  readonly removed = output<void>();
  readonly closed = output<void>();

  private readonly injector = inject(Injector);
  private readonly dialog = viewChild<ElementRef<HTMLDialogElement>>('dialog');
  private readonly priceInput = viewChild<ElementRef<HTMLInputElement>>('priceField');
  private readonly categoryRow = viewChild<ElementRef<HTMLElement>>('categoryRow');

  protected readonly categories = CATEGORY_KEYS;
  /** Símbolo da unidade (não se traduz). */
  protected readonly kg = 'kg';
  protected readonly money = formatMoney;
  protected readonly day = formatDay;
  protected readonly quantity = signal('1');
  protected readonly price = signal('');
  protected readonly regular = signal('');
  protected readonly promo = signal<PromoKind>('off');
  protected readonly error = signal<string | null>(null);
  /** Abrir já com o cursor no preço (o toque veio do preço da linha). */
  readonly focusPrice = input(false);

  protected readonly current = computed(() => {
    const item = this.item();
    return item ? categoryOf(item.product) : null;
  });
  protected readonly variants = computed(() => {
    const item = this.item();
    return item ? variantsOf(item.product.name) : [];
  });
  protected readonly isKg = computed(() => this.item()?.product.unit === 'kg');
  /** O que sai por unidade na promoção "leve N pague M", para a pessoa conferir. */
  protected readonly takePay = computed(() => {
    const kind = this.promo();
    if (kind !== '3x2' && kind !== '2x1') return null;
    const sticker = parseMoney(this.price());
    if (sticker === null || sticker === undefined) return null;
    const rule = TAKE_PAY[kind];
    const each = takePayPrice(sticker, rule.take, rule.pay);
    return each === null ? null : formatMoney(each);
  });

  private readonly productId = computed(() => this.item()?.product.id ?? null);
  /** A pessoa já mexeu na fileira de categorias: daí em diante ela não rola sozinha. */
  private rowTouched = false;
  /** O texto que a promoção já tinha: salvar sem mexer nela não o troca. */
  private keptNote: string | null = null;
  /** O que os campos diziam ao abrir, para saber o que a pessoa mudou. */
  private openedQuantity: number | null = null;
  private openedPrice: ReturnType<ShoppingItemSheet['readPrice']> = null;

  constructor() {
    // Os campos só recomeçam quando a folha abre ou o produto muda: notícia do feed não apaga o que foi digitado.
    effect(() => {
      this.productId();
      untracked(() => {
        const item = this.item();
        if (!item) {
          this.dismiss();
          return;
        }
        this.reset(item);
        this.open();
      });
    });
    // A categoria pode chegar ou mudar com a folha já aberta: a fileira acompanha, a não ser que a pessoa já a use.
    effect(() => {
      this.productId();
      if (!this.current()) return;
      afterNextRender(
        () => {
          const chosen = this.chosenCategory();
          if (chosen && !this.rowTouched && this.dialog()?.nativeElement.open) centreInRow(chosen);
        },
        { injector: this.injector },
      );
    });
  }

  protected label(key: CategoryKey): string {
    return categoryLabel(key);
  }

  protected drawing(key: CategoryKey): string {
    return categoryDrawing(key);
  }

  protected step(delta: number): void {
    const now = this.readQuantity() ?? 1;
    const step = this.isKg() ? 0.1 * delta : delta;
    const next = Math.round((now + step) * 1000) / 1000;
    if (next > 0) this.quantity.set(String(next).replace('.', ','));
  }

  protected save(): void {
    const quantity = this.readQuantity();
    if (quantity === null) {
      this.error.set(
        $localize`:@@shopping.sheet.quantity-error:Digite uma quantidade como 2 ou 1,5.`,
      );
      return;
    }
    const changed: SheetResult = quantity === this.openedQuantity ? {} : { quantity };
    if (this.mode() === 'list') {
      this.saved.emit(changed);
      this.close();
      return;
    }
    const price = this.readPrice();
    if (price === null) {
      this.error.set($localize`:@@shopping.notice.money:Digite um valor como 12,50.`);
      return;
    }
    if (price === 'regular-not-above') {
      this.error.set(
        $localize`:@@shopping.sheet.regular-error:O preço normal precisa ser maior que o de agora.`,
      );
      return;
    }
    this.saved.emit(samePrice(price, this.openedPrice) ? changed : { ...changed, price });
    this.close();
  }

  protected remove(): void {
    this.removed.emit();
    this.close();
  }

  protected pickVariant(variant: string): void {
    this.variant.emit(variant);
    this.close();
  }

  protected close(): void {
    const dialog = this.dialog()?.nativeElement;
    if (!dialog?.open) {
      this.closed.emit();
      return;
    }
    leaveDialog(dialog, () => {
      dialog.close();
      dialog.classList.remove('closing');
      this.closed.emit();
    });
  }

  protected cancel(event: Event): void {
    event.preventDefault();
    this.close();
  }

  private open(): void {
    afterNextRender(
      () => {
        const dialog = this.dialog()?.nativeElement;
        if (!dialog || dialog.open) return;
        dialog.showModal();
        if (!dialog.dataset['wired']) {
          dialog.dataset['wired'] = '1';
          onDialogBackdropClick(dialog, () => this.close());
          for (const gesture of ['pointerdown', 'wheel', 'keydown'])
            dialog.addEventListener(gesture, (event) => this.noteRowUse(event), { passive: true });
        }
        // A categoria do item pode estar no fim da fileira: a folha abre com ela à vista. O foco vai junto porque o
        // Safari rola até o elemento focado num temporizador próprio, às vezes depois de tudo isto: com o foco no
        // primeiro chip, que a folha escolhe ao abrir, a fileira voltava ao começo.
        const chosen = this.chosenCategory();
        chosen?.focus({ preventScroll: true });
        chosen?.scrollIntoView?.({ inline: 'center', block: 'nearest' });
        if (this.focusPrice() && this.mode() === 'market') this.priceInput()?.nativeElement.focus();
      },
      { injector: this.injector },
    );
  }

  private noteRowUse(event: Event): void {
    if (this.categoryRow()?.nativeElement.contains(event.target as Node)) this.rowTouched = true;
  }

  private chosenCategory(): HTMLElement | null {
    const row = this.categoryRow()?.nativeElement;
    return row?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? null;
  }

  /** O item sumiu: não sobra um modal vazio. Uma saída já em andamento termina sozinha. */
  private dismiss(): void {
    const dialog = this.dialog()?.nativeElement;
    if (dialog && !dialog.classList.contains('closing')) closeDialog(dialog);
  }

  private reset(item: SheetItem): void {
    this.rowTouched = false;
    this.error.set(null);
    this.quantity.set(String(item.quantity).replace('.', ','));
    const note = item.promoNote || null;
    const hasRegular = item.regularPrice !== null && item.regularPrice !== undefined;
    const kind: PromoKind =
      hasRegular && note === TAKE_PAY['3x2'].note
        ? '3x2'
        : hasRegular && note === TAKE_PAY['2x1'].note
          ? '2x1'
          : hasRegular || note
            ? 'lower'
            : 'off';
    this.promo.set(kind);
    this.keptNote = kind === 'lower' ? note : null;
    // Na "leve N pague M" o campo mostra o preço da etiqueta (o normal); a conta do que sai por unidade é refeita.
    this.price.set(
      moneyField(kind === '3x2' || kind === '2x1' ? item.regularPrice : item.unitPrice),
    );
    this.regular.set(kind === 'lower' ? moneyField(item.regularPrice) : '');
    this.openedQuantity = this.readQuantity();
    this.openedPrice = this.readPrice();
  }

  private readQuantity(): number | null {
    const text = this.quantity().trim().replace(',', '.');
    if (!/^\d+(\.\d{1,3})?$/.test(text)) return null;
    const value = Number(text);
    return value > 0 && value <= 999_999.999 ? value : null;
  }

  /**
   * O preço como vai para a linha; `null` quando algum campo não é dinheiro. O preço normal só vai acima do pago (o
   * servidor recusa o resto): na "leve N pague M" que não baixa nada (etiqueta zero), vai só o preço.
   */
  private readPrice(): PriceChange | 'regular-not-above' | null {
    const typed = parseMoney(this.price());
    if (typed === null) return null;
    const kind = this.promo();
    if (typed === undefined) return { unitPrice: null };
    if (kind === '3x2' || kind === '2x1') {
      const rule = TAKE_PAY[kind];
      const each = takePayPrice(typed, rule.take, rule.pay);
      if (each === null || each >= typed) return { unitPrice: typed };
      return {
        unitPrice: each,
        regularPrice: typed,
        promoNote: rule.note,
      };
    }
    if (kind === 'lower') {
      const regular = parseMoney(this.regular());
      if (regular === null) return null;
      if (regular !== undefined && regular <= typed) return 'regular-not-above';
      return {
        unitPrice: typed,
        regularPrice: regular ?? null,
        promoNote: this.keptNote ?? $localize`:@@shopping.promo.lower:preço de promoção`,
      };
    }
    return { unitPrice: typed };
  }
}

/** Centra o chip na fileira que rola de lado, sem mexer na rolagem da folha. */
function centreInRow(chip: HTMLElement): void {
  const row = chip.parentElement;
  if (!row) return;
  const own = chip.getBoundingClientRect();
  const box = row.getBoundingClientRect();
  row.scrollLeft += own.left - box.left - (box.width - own.width) / 2;
}

function samePrice(price: PriceChange, opened: PriceChange | string | null): boolean {
  return (
    opened !== null &&
    typeof opened !== 'string' &&
    price.unitPrice === opened.unitPrice &&
    (price.regularPrice ?? null) === (opened.regularPrice ?? null) &&
    (price.promoNote ?? null) === (opened.promoNote ?? null)
  );
}
