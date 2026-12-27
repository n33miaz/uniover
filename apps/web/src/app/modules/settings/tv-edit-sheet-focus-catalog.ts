import { Signal, computed, signal } from '@angular/core';
import { FOCUS_APP_NAMES } from './focus-app-names';
import { SystemApi, TvAppOption, TvFocusCatalog, TvItem } from './system-api';
import { CatalogRow, sameSet } from './tv-edit-sheet-model';

/** O catálogo de apps do Modo Foco na folha da TV: o que está no servidor e o que foi marcado antes de salvar. */
export class TvEditSheetFocusCatalog {
  /** O catálogo como está no servidor (`null` até chegar, ou se não deu para ler: aí a lista não aparece). */
  private readonly saved = signal<TvFocusCatalog | null>(null);
  /** O que o administrador marcou agora, antes de salvar. */
  readonly chosen = signal<readonly string[]>([]);
  /** Os apps do catálogo primeiro, depois os outros instalados: cada um com um interruptor. */
  readonly rows = computed<readonly CatalogRow[]>(() => {
    if (this.saved() === null) return [];
    const chosen = new Set(this.chosen());
    const labels = new Map(this.apps().map((app) => [app.package, app.label]));
    const rows = [...new Set([...chosen, ...labels.keys()])].map((name) => ({
      package: name,
      label: labels.get(name) ?? FOCUS_APP_NAMES[name] ?? name,
      on: chosen.has(name),
    }));
    return rows.sort(
      (a, b) => Number(b.on) - Number(a.on) || a.label.localeCompare(b.label, 'pt-BR'),
    );
  });
  readonly changed = computed(() => {
    const saved = this.saved();
    return saved !== null && !sameSet(this.chosen(), saved.packages);
  });

  constructor(
    private readonly api: SystemApi,
    private readonly apps: Signal<readonly TvAppOption[]>,
  ) {}

  toggle(packageName: string, on: boolean): void {
    this.chosen.update((items) =>
      on ? [...new Set([...items, packageName])] : items.filter((item) => item !== packageName),
    );
  }

  /** "Voltar ao Padrão" do catálogo: a lista de fábrica do agente (a API a entrega junto do catálogo). */
  restore(): void {
    const saved = this.saved();
    if (saved) this.chosen.set(saved.defaults);
  }

  /** O catálogo só se lê onde ele existe: numa Android TV que já existe (Samsung e Roku não têm o Modo Foco). */
  async load(tv: TvItem | null): Promise<void> {
    if (!tv || tv.kind === 'samsung' || tv.kind === 'roku') return;
    try {
      const saved = await this.api.tvFocusCatalog(tv.id);
      this.saved.set(saved);
      this.chosen.set(saved.packages);
    } catch {
      // Sem o catálogo a lista não aparece; o resto da folha segue como sempre.
    }
  }
}
