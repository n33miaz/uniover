import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  ElementRef,
  InjectionToken,
  Injector,
  output,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { TvAccess } from '../data/tv-access';
import { controlRanks, movedOrder, movedToOrder } from '../data/tv-order';
import { TvPrefs } from '../data/tv-prefs';
import { TvStore } from '../data/tv-store';
import { filterApps, iconsFirst } from '../data/tv-suggestions';
import { TvShortcut, shortcutLabel } from '../data/tv-types';
import { AppIcon } from './app-icon';
import { AppsUnavailable } from './apps-unavailable';
import { PressFx } from '../../../shared/ui/press-fx';
import { TvIcon } from '../../../shared/ui/tv-icon';

/**
 * Procurar um app na loja da TV para instalar. A pessoa digita o nome e, se não achou o app entre os instalados, este
 * gancho abre a busca na loja da própria TV. Sem gancho (o padrão), a linha de busca na loja nem aparece: nenhum
 * comando existe hoje para abrir a loja, e o modal não promete o que não faz. Devolve `true` quando a TV abriu a busca.
 */
export type TvStoreSearch = (query: string) => Promise<boolean>;

export const TV_STORE_SEARCH = new InjectionToken<TvStoreSearch | null>('TV_STORE_SEARCH', {
  providedIn: 'root',
  factory: () => null,
});

/** Quanto a linha leva até o lugar novo: o `--dur-base` e o `--ease-out` da folha de estilos. */
const GLIDE: KeyframeAnimationOptions = {
  duration: 200,
  easing: 'cubic-bezier(0.22, 0.8, 0.24, 1)',
};

/**
 * O modal de apps: o único lugar onde se escolhe o que aparece no controle. Abre pelo azulejo "+" no fim da fileira
 * de atalhos e pelo item de apps do menu de três pontos. Todos os apps instalados na TV numa lista só, em duas
 * seções: os que aparecem na fileira (com setas para mudar a ordem e o interruptor ligado) e os ocultos (interruptor
 * desligado). Com busca por nome ou pacote as duas seções continuam, mas as setas e a alça saem (os vizinhos estariam escondidos). Quem
 * não edita os atalhos vê a lista sem os controles. Se a primeira leitura não veio no prazo, diz isso e oferece tentar
 * de novo; sem lista, diz por que e oferece o conserto.
 *
 * Tocar no interruptor oculta ou mostra o app na hora (a mesma lista que a API guarda por TV, vista por todos os
 * aparelhos); as setas movem o app um passo na fileira e a alça, à esquerda da foto, o arrasta pela lista; cada app
 * mostra o número do seu lugar. A lista de apps da TV é lida de novo toda vez que o modal abre.
 */
@Component({
  selector: 'app-tv-apps-modal',
  imports: [AppIcon, AppsUnavailable, NgTemplateOutlet, PressFx, TvIcon],
  templateUrl: './apps-modal.html',
  styleUrl: './apps-modal.css',
})
export class AppsModal {
  protected readonly store = inject(TvStore);
  protected readonly access = inject(TvAccess);
  protected readonly prefs = inject(TvPrefs);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly storeSearch = inject(TV_STORE_SEARCH);

  /** Quem só abre apps (sem editar os atalhos) tocou num app: ele foi aberto na TV e o painel pode fechar. */
  readonly done = output<void>();

  protected readonly query = signal('');
  protected readonly busy = signal(false);
  /** Onde o app ficou depois de mexer: lido pelo leitor de tela. */
  protected readonly announcement = signal('');
  protected readonly refreshing = signal(false);
  /** O app que a alça está arrastando e o quanto a linha dele já andou na vertical (px). */
  protected readonly dragId = signal<string | null>(null);
  protected readonly dragOffset = signal(0);
  private dragStartY = 0;
  private dragPointer = -1;

  constructor() {
    // O modal nasce a cada vez que abre: pede à TV a lista de apps em silêncio (a loja limita a uma vez por intervalo).
    if (this.access.launch()) void this.store.refreshShortcuts({ quiet: true });
    // O efeito roda antes de o modelo redesenhar: as linhas ainda estão no lugar antigo.
    let lastQuery = '';
    effect(() => {
      this.shown();
      this.hidden();
      const typed = this.query() !== lastQuery;
      lastQuery = this.query();
      if (!typed) this.glideRows();
    });
  }

  /** As linhas que mudaram de lugar deslizam até o novo; quem pediu menos movimento vê a troca seca. */
  private glideRows(): void {
    if (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches !== false) return;
    const before = new Map(this.rowTops().map(([row, top]) => [row.dataset['row'], top]));
    if (before.size === 0) return;
    afterNextRender(
      () => {
        for (const [row, top] of this.rowTops()) {
          const from = before.get(row.dataset['row']);
          if (from === undefined || Math.abs(from - top) < 1) continue;
          row.animate([{ transform: `translateY(${from - top}px)` }, { transform: 'none' }], GLIDE);
        }
      },
      { injector: this.injector },
    );
  }

  /** Cada linha e a altura dela dentro da lista, para a rolagem não contar como mudança de lugar. */
  private rowTops(): [HTMLElement, number][] {
    const host = this.host.nativeElement;
    const origin = host.getBoundingClientRect().top;
    return [...host.querySelectorAll<HTMLElement>('[data-row]')].map((row) => [
      row,
      row.getBoundingClientRect().top - origin,
    ]);
  }

  /** Na ordem da fileira (a da lista da TV), não a das marcas: o modal mostra a ordem que a pessoa está mexendo. */
  private readonly ordered = computed(() =>
    (this.store.shortcuts() ?? []).filter((item) => item.installed),
  );
  protected readonly matches = computed(() => filterApps(this.ordered(), this.query()));
  protected readonly searching = computed(() => this.query().trim() !== '');
  protected readonly shown = computed(() => this.matches().filter((item) => item.enabled));
  /** Os ocultos sem ícone ficam no fim: só a ordem na tela, a guardada não muda. */
  protected readonly hidden = computed(() =>
    iconsFirst(this.matches().filter((item) => !item.enabled)),
  );
  protected readonly ranks = computed(() => controlRanks(this.store.shortcuts() ?? []));

  /**
   * Sem lista ainda, o modelo escolhe entre a falha (`shortcutsFailed`), o esqueleto (`shortcutsLoading`) e a espera
   * curta em silêncio; o cartão de vazio só vale depois que a lista chegou, para não dizer "nenhum app" antes da hora.
   */
  protected readonly loaded = computed(() => this.store.shortcuts() !== null);
  protected readonly empty = computed(() => this.loaded() && this.ordered().length === 0);
  protected readonly canStoreSearch = computed(
    () => this.storeSearch !== null && this.searching() && this.access.launch(),
  );

  protected label(item: TvShortcut): string {
    return shortcutLabel(item);
  }

  protected onQuery(event: Event): void {
    const host = this.host.nativeElement;
    const body = host.parentElement;
    // A folha é presa embaixo: sem guardar a altura, a lista filtrada encolheria e o campo fugiria do dedo.
    if (!this.searching() && body) {
      const { paddingTop, paddingBottom } = getComputedStyle(body);
      const room = body.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom);
      host.style.minHeight = `${Math.min(host.offsetHeight, room)}px`;
    }
    this.query.set((event.target as HTMLInputElement).value);
  }

  protected clear(): void {
    this.query.set('');
    this.focusAfterRender('input[type="search"]');
  }

  protected toggleLabel(item: TvShortcut): string {
    const name = shortcutLabel(item);
    return item.enabled
      ? $localize`:@@tv.appsmodal.hide:Ocultar ${name}:name:`
      : $localize`:@@tv.appsmodal.show:Mostrar ${name}:name:`;
  }

  protected moveLabel(item: TvShortcut, up: boolean): string {
    const name = shortcutLabel(item);
    return up
      ? $localize`:@@tv.appsmodal.up:Subir ${name}:name:`
      : $localize`:@@tv.appsmodal.down:Descer ${name}:name:`;
  }

  protected canMove(item: TvShortcut, delta: -1 | 1): boolean {
    const rank = this.ranks().get(item.id);
    if (!rank || this.searching()) return false;
    return delta < 0 ? rank.index > 0 : rank.index < rank.count - 1;
  }

  protected async toggle(item: TvShortcut): Promise<void> {
    if (this.busy()) {
      // O toque já virou o interruptor no DOM; como ele não vale, a chave volta ao que a lista diz.
      this.rollbackSwitch(item);
      return;
    }
    this.busy.set(true);
    try {
      const saved = await this.store.setShortcutEnabled(item.id, !item.enabled);
      if (!saved) this.rollbackSwitch(item);
    } finally {
      this.busy.set(false);
      this.focusAfterRender(`[data-toggle="${item.id}"]`);
    }
  }

  /**
   * Move um app um passo na fileira (a mudança é otimista: a tela já mostra a ordem nova). O botão de mover fica
   * focável mesmo na ponta (`aria-disabled`), então o foco acompanha o app sem cair no `document.body`. Se a ordem não
   * mudou (sem rede, por exemplo, ou já na ponta), nada é dito nem refocado.
   */
  protected move(item: TvShortcut, delta: -1 | 1): void {
    const before = this.ranks().get(item.id);
    const ids = movedOrder(this.store.shortcuts() ?? [], item.id, delta);
    if (!before || !ids) return;
    void this.store.reorder(ids).then((saved) => {
      // Recusada: a lista já voltou ao que era e o aviso de erro diz isso; "onde ficou" deixou de ser verdade.
      if (!saved) this.announcement.set('');
    });
    const after = this.ranks().get(item.id);
    if (!after || after.index === before.index) return;
    const name = shortcutLabel(item);
    const position = after.index + 1;
    const count = after.count;
    this.announcement.set(
      $localize`:@@tv.appsmodal.moved:${name}:name:, posição ${position}:position: de ${count}:count:`,
    );
    this.focusAfterRender(`[data-move="${delta < 0 ? 'up' : 'down'}"][data-for="${item.id}"]`);
  }

  protected gripLabel(item: TvShortcut): string {
    const name = shortcutLabel(item);
    const rank = this.ranks().get(item.id);
    const position = (rank?.index ?? 0) + 1;
    const count = rank?.count ?? 1;
    return $localize`:@@tv.appsmodal.grip:Arrastar ${name}:name:, posição ${position}:position: de ${count}:count:`;
  }

  /** As setas do teclado na alça movem o app um passo, como as setas de ordem. */
  protected gripKey(event: Event, item: TvShortcut, delta: -1 | 1): void {
    event.preventDefault();
    this.move(item, delta);
    this.focusAfterRender(`[data-grip="${item.id}"]`);
  }

  protected dragStart(event: PointerEvent, item: TvShortcut): void {
    if (event.button > 0) return;
    // Um arrasto anterior cuja soltura não chegou à alça (sem captura do ponteiro) não pode travar os próximos.
    if (this.dragId() !== null) this.dragCancel();
    event.preventDefault();
    try {
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    } catch {
      // Ponteiro que já acabou (ou sintético): o arrastar segue sem a captura.
    }
    this.dragPointer = event.pointerId;
    this.dragStartY = event.clientY;
    this.dragOffset.set(0);
    this.dragId.set(item.id);
  }

  protected dragMove(event: PointerEvent): void {
    if (this.dragId() === null || event.pointerId !== this.dragPointer) return;
    this.dragOffset.set(event.clientY - this.dragStartY);
  }

  /** Soltou: o app vai para o lugar da linha sobre a qual a alça parou (a do meio da linha mais próxima do dedo). */
  protected dragEnd(event: PointerEvent): void {
    const id = this.dragId();
    if (id === null || event.pointerId !== this.dragPointer) return;
    const rows = this.shown();
    const elements = rows.map((row) =>
      this.host.nativeElement.querySelector<HTMLElement>(`[data-row="${row.id}"]`),
    );
    const rects = elements.map((element) => element?.getBoundingClientRect());
    const selfIndex = rows.findIndex((row) => row.id === id);
    const self = rects[selfIndex];
    // A tela pode ainda não ter o último movimento: do retângulo sai só o deslocamento que já está no DOM.
    const applied = /translateY\((.+)px\)/.exec(elements[selfIndex]?.style.transform ?? '');
    const delta = event.clientY - this.dragStartY;
    this.dragCancel();
    if (!self) return;
    // O lugar de origem da linha arrastada é o dela sem o deslocamento; as outras ficam onde estão.
    const origin = self.top + self.height / 2 - Number(applied?.[1] ?? 0);
    const center = origin + delta;
    let target = selfIndex;
    let best = Infinity;
    rects.forEach((rect, index) => {
      if (!rect) return;
      const own = index === selfIndex ? origin : rect.top + rect.height / 2;
      const distance = Math.abs(own - center);
      if (distance < best) {
        best = distance;
        target = index;
      }
    });
    const rank = this.ranks().get(rows[target].id);
    const before = this.ranks().get(id);
    const ids = rank ? movedToOrder(this.store.shortcuts() ?? [], id, rank.index) : null;
    if (!ids || !before) return;
    void this.store.reorder(ids).then((saved) => {
      if (!saved) this.announcement.set('');
    });
    const after = this.ranks().get(id);
    if (after && after.index !== before.index) {
      const item = rows[rows.findIndex((row) => row.id === id)];
      const name = shortcutLabel(item);
      const position = after.index + 1;
      const count = after.count;
      this.announcement.set(
        $localize`:@@tv.appsmodal.moved:${name}:name:, posição ${position}:position: de ${count}:count:`,
      );
    }
    this.focusAfterRender(`[data-grip="${id}"]`);
  }

  /** Com evento, só o ponteiro que arrasta encerra o arrasto (cancelamento ou captura perdida). */
  protected dragCancel(event?: PointerEvent): void {
    if (event && event.pointerId !== this.dragPointer) return;
    this.dragId.set(null);
    this.dragOffset.set(0);
    this.dragPointer = -1;
  }

  protected async launch(item: TvShortcut): Promise<void> {
    if (await this.store.launch(item)) this.done.emit();
  }

  /** A primeira leitura não veio no prazo: lê tudo de novo (o estado e a lista), que ganha uma nova espera. */
  protected async retry(): Promise<void> {
    if (this.refreshing()) return;
    this.refreshing.set(true);
    try {
      await this.store.refresh();
    } finally {
      this.refreshing.set(false);
    }
  }

  /** A mudança do interruptor não valeu (ocupado ou recusada): ele volta à posição que a lista diz. */
  private rollbackSwitch(item: TvShortcut): void {
    const input = this.host.nativeElement.querySelector<HTMLInputElement>(
      `[data-toggle="${item.id}"]`,
    );
    if (input) input.checked = item.enabled;
  }

  protected async searchStore(): Promise<void> {
    await this.storeSearch?.(this.query().trim());
  }

  private focusAfterRender(selector: string): void {
    afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus(), {
      injector: this.injector,
    });
  }
}
