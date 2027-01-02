import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  linkedSignal,
  output,
  signal,
} from '@angular/core';
import { WidgetPref, moveWidget, moveWidgetTo } from '../../core/modules/module-prefs';
import { ModuleIcon, ModuleRegistry } from '../../core/modules/module-registry';
import { CustomizeFrame } from '../../shared/ui/customize-frame';
import { PrefersReducedMotion } from '../../shared/ui/prefers-reduced-motion';
import { ListDrag } from '../../shared/ui/list-drag';
import { HomeGlyph } from './home-glyph';
import { slideRow } from './home-slide';
import { ModuleAppIcon } from './module-app-icon';

interface EditGroup {
  readonly id: 'active' | 'planned';
  readonly label: string;
  readonly items: readonly WidgetPref[];
}

/**
 * Folha de edição da Início, na mesma moldura da folha do controle da TV: mostrar, esconder e mudar a ordem dos módulos.
 * Cada mudança vale na hora (`changed`, com a lista inteira); um arrasto só conta quando a linha é solta.
 */
@Component({
  selector: 'app-home-edit-sheet',
  imports: [CustomizeFrame, HomeGlyph, ModuleAppIcon],
  templateUrl: './home-edit-sheet.html',
  styleUrls: ['./home-edit-sheet.css', '../../shared/ui/customize-block.css'],
})
export class HomeEditSheet {
  private readonly registry = inject(ModuleRegistry);
  private readonly injector = inject(Injector);
  private readonly motion = inject(PrefersReducedMotion);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  readonly widgets = input.required<readonly WidgetPref[]>();
  /** Os módulos que ainda não funcionam para esta conta (a Início sabe, pelo estado de cada cartão); sem ela vale o catálogo. */
  readonly plannedIds = input<ReadonlySet<string> | null>(null);
  readonly changed = output<readonly WidgetPref[]>();
  readonly closed = output<void>();

  /** A lista na tela: a da Início, menos durante um arrasto, quando já mostra a ordem que vai valer. */
  private readonly draft = linkedSignal(() => this.widgets());
  protected readonly drag = new ListDrag();
  /** O lugar novo de quem mudou, para o leitor de tela. */
  protected readonly moved = signal('');
  protected readonly restoreLabel = $localize`:@@home.sheet.restore:Voltar ao Padrão`;

  /** Os que funcionam e os "em breve" à parte: a Início sempre mostra uns antes dos outros, então a ordem é dentro de cada grupo. */
  protected readonly groups = computed(() => this.grouped(this.draft()));

  /**
   * A ordem do catálogo, com todos os módulos visíveis. Só entram os módulos que a folha já mostra (o convidado não ganha o
   * que a conta dele não vê).
   */
  protected readonly defaults = computed<readonly WidgetPref[]>(() => {
    const position = (id: string) => this.registry.modules.findIndex((module) => module.id === id);
    return [...this.widgets()]
      .sort((a, b) => position(a.id) - position(b.id))
      .map((item) => ({
        ...item,
        size: this.registry.find(item.id)?.defaultSize ?? item.size,
        enabled: true,
      }));
  });

  protected readonly customized = computed(() => {
    const shown = (groups: readonly EditGroup[]) =>
      groups.flatMap(({ items }) => items.map((item) => `${item.id}:${item.enabled}`)).join();
    return shown(this.groups()) !== shown(this.grouped(this.defaults()));
  });

  protected title(id: string): string {
    return this.registry.find(id)?.title ?? id;
  }

  /** O mesmo ícone de app do cartão da Início; módulo desconhecido cai no desenho genérico da TV. */
  protected iconOf(id: string): ModuleIcon {
    return this.registry.find(id)?.icon ?? 'tv';
  }

  protected showLabel(id: string): string {
    return $localize`:@@home.sheet.show:Mostrar ${this.title(id)}:title: na Início`;
  }

  protected upLabel(id: string): string {
    return $localize`:@@home.sheet.up:Subir ${this.title(id)}:title:`;
  }

  protected downLabel(id: string): string {
    return $localize`:@@home.sheet.down:Descer ${this.title(id)}:title:`;
  }

  protected set(next: readonly WidgetPref[]): void {
    this.draft.set(next);
    this.changed.emit(next);
  }

  protected setEnabled(id: string, enabled: boolean): void {
    this.set(this.draft().map((item) => (item.id === id ? { ...item, enabled } : item)));
  }

  protected move(id: string, delta: -1 | 1): void {
    this.glide();
    this.set(moveWidget(this.draft(), id, delta));
    this.say(id);
    // O botão que o usuário apertou muda de lugar na lista; devolve o foco para ele (ou para o par, na ponta).
    afterNextRender(
      () => {
        const row = this.host.querySelector<HTMLElement>(`[data-id="${id}"]`);
        const wanted = row?.querySelector<HTMLButtonElement>(delta < 0 ? '.up' : '.down');
        (wanted && !wanted.disabled
          ? wanted
          : row?.querySelector<HTMLButtonElement>('button:not(:disabled)')
        )?.focus();
      },
      { injector: this.injector },
    );
  }

  protected dragOver(event: PointerEvent, group: readonly WidgetPref[]): void {
    const move = this.drag.over(event);
    if (!move || !group.some((item) => item.id === move.overId)) return;
    const to = this.draft().findIndex((item) => item.id === move.overId);
    this.glide();
    this.draft.update((list) => moveWidgetTo(list, move.id, to));
  }

  /** A linha foi solta (ou a captura se perdeu): a ordem que ela tem passa a valer, uma vez. */
  protected drop(event: PointerEvent): void {
    const dragged = this.drag.dragging();
    this.drag.end(event);
    if (dragged === null || this.drag.dragging() !== null) return;
    if (this.draft() !== this.widgets()) this.say(dragged);
    this.keepOrder();
  }

  protected leave(): void {
    if (this.drag.dragging() !== null) this.keepOrder();
    this.closed.emit();
  }

  /** As linhas que trocarem de lugar no próximo desenho deslizam até o novo. */
  private glide(): void {
    if (this.motion.reduced()) return;
    const rows = () => Array.from(this.host.querySelectorAll<HTMLElement>('.row'));
    const before = new Map(rows().map((row) => [row.dataset['id'], row.offsetTop]));
    afterNextRender(
      () => {
        for (const row of rows()) slideRow(row, before.get(row.dataset['id']));
      },
      { injector: this.injector },
    );
  }

  private say(id: string): void {
    const rows = this.groups().find(({ items }) => items.some((item) => item.id === id))?.items;
    if (!rows) return;
    const place = rows.findIndex((item) => item.id === id) + 1;
    this.moved.set(
      $localize`:@@home.said.order:${this.title(id)}:title:, posição ${place}:place: de ${rows.length}:total:`,
    );
  }

  private keepOrder(): void {
    if (this.draft() !== this.widgets()) this.changed.emit(this.draft());
  }

  /** Módulo sem tela ainda: vai no grupo "Em Breve", com o ícone no cinza discreto do cartão. */
  private isPlanned(id: string): boolean {
    const known = this.plannedIds();
    if (known) return known.has(id);
    const module = this.registry.find(id);
    return module ? this.registry.statusOf(module) === 'soon' : false;
  }

  private grouped(list: readonly WidgetPref[]): readonly EditGroup[] {
    const groups: readonly EditGroup[] = [
      {
        id: 'active',
        label: $localize`:@@home.modules:Módulos`,
        items: list.filter((item) => !this.isPlanned(item.id)),
      },
      {
        id: 'planned',
        label: $localize`:@@home.sheet.planned:Em Breve`,
        items: list.filter((item) => this.isPlanned(item.id)),
      },
    ];
    return groups.filter((group) => group.items.length > 0);
  }
}
