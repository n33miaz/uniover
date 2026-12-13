import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  ElementRef,
  InjectionToken,
  Injector,
  output,
  afterNextRender,
  computed,
  inject,
  signal,
} from '@angular/core';
import { TvAccess } from '../data/tv-access';
import { appsAvailability } from '../data/tv-apps-availability';
import { controlRanks, movedOrder } from '../data/tv-order';
import { TvStore } from '../data/tv-store';
import { filterApps, rankInstalledApps } from '../data/tv-suggestions';
import { TvShortcut, shortcutLabel } from '../data/tv-types';
import { AppIcon } from './app-icon';
import { AppsUnavailable } from './apps-unavailable';
import { TvIcon } from './tv-icon';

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

/**
 * O modal de apps: o único lugar onde se escolhe o que aparece no controle. Abre pelo azulejo "+" no fim da fileira
 * de atalhos e pelo item de apps do menu de três pontos. Todos os apps instalados na TV numa lista só, em duas
 * seções: os que aparecem na fileira (com setas para mudar a ordem e o interruptor ligado) e os ocultos (interruptor
 * desligado). Com busca por nome ou pacote a lista fica plana e as setas saem (os vizinhos estariam escondidos). Quem
 * não edita os atalhos vê a lista sem os controles. Sem lista, diz por que e oferece o conserto.
 *
 * Tocar no interruptor oculta ou mostra o app na hora (a mesma lista que a API guarda por TV, vista por todos os
 * aparelhos); as setas movem o app um passo na fileira.
 */
@Component({
  selector: 'app-tv-apps-modal',
  imports: [AppIcon, AppsUnavailable, NgTemplateOutlet, TvIcon],
  templateUrl: './apps-modal.html',
  styleUrl: './apps-modal.css',
})
export class AppsModal {
  protected readonly store = inject(TvStore);
  protected readonly access = inject(TvAccess);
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

  private readonly installed = computed(() => rankInstalledApps(this.store.shortcuts()));
  /** Na ordem da fileira (a da lista da TV), não a das marcas: o modal mostra a ordem que a pessoa está mexendo. */
  private readonly ordered = computed(() =>
    (this.store.shortcuts() ?? []).filter((item) => item.installed),
  );
  protected readonly matches = computed(() => filterApps(this.ordered(), this.query()));
  protected readonly searching = computed(() => this.query().trim() !== '');
  protected readonly shown = computed(() => this.matches().filter((item) => item.enabled));
  protected readonly hidden = computed(() => this.matches().filter((item) => !item.enabled));
  protected readonly ranks = computed(() => controlRanks(this.store.shortcuts() ?? []));

  protected readonly loaded = computed(() => this.store.shortcuts() !== null);
  protected readonly empty = computed(() => this.loaded() && this.installed().length === 0);
  protected readonly canStoreSearch = computed(
    () => this.storeSearch !== null && this.searching() && this.access.launch(),
  );
  protected readonly blocked = computed(
    () =>
      appsAvailability({
        shortcuts: this.store.shortcuts(),
        state: this.store.state(),
        tv: this.store.selectedTv(),
      }) !== 'ready',
  );

  protected label(item: TvShortcut): string {
    return shortcutLabel(item);
  }

  protected onQuery(event: Event): void {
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
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await this.store.setShortcutEnabled(item.id, !item.enabled);
    } finally {
      this.busy.set(false);
      this.focusAfterRender(`[data-toggle="${item.id}"]`);
    }
  }

  /** Move um app um passo na fileira; o foco acompanha o botão usado, que muda de lugar na lista. */
  protected move(item: TvShortcut, delta: -1 | 1): void {
    const ids = movedOrder(this.store.shortcuts() ?? [], item.id, delta);
    if (!ids) return;
    void this.store.reorder(ids).then((saved) => {
      if (!saved) this.announcement.set('');
    });
    const after = this.ranks().get(item.id);
    if (after) {
      const name = shortcutLabel(item);
      const position = after.index + 1;
      const count = after.count;
      this.announcement.set(
        $localize`:@@tv.appsmodal.moved:${name}:name:, posição ${position}:position: de ${count}:count:`,
      );
    }
    this.focusAfterRender(`[data-move="${delta < 0 ? 'up' : 'down'}"][data-for="${item.id}"]`);
  }

  protected async launch(item: TvShortcut): Promise<void> {
    if (await this.store.launch(item)) this.done.emit();
  }

  protected async refresh(): Promise<void> {
    if (this.refreshing()) return;
    this.refreshing.set(true);
    try {
      await this.store.refreshShortcuts();
    } finally {
      this.refreshing.set(false);
    }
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
