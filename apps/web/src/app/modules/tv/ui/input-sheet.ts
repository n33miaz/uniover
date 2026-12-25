import { Component, DestroyRef, computed, inject, output, signal } from '@angular/core';
import { TvIcon } from '../../../shared/ui/tv-icon';
import { describeFailure } from '../data/tv-errors';
import { type TvInput, type TvInputList, TvInputs, inputLabel, inputPort } from '../data/tv-inputs';
import { TvStore } from '../data/tv-store';
import { LoadingFrame } from '../../../shared/ui/skeleton/loading-frame';
import { Skeleton } from '../../../shared/ui/skeleton/skeleton';

/**
 * A folha "Entradas" (vai dentro de um `TvPanel`): as entradas que a TV disse ter, com a da tela marcada quando ela diz.
 * Um toque troca e fecha. A TV que não lista nenhuma fica com o menu dela, e o texto diz isso: nada é suposto.
 */
@Component({
  selector: 'app-tv-input-sheet',
  imports: [LoadingFrame, Skeleton, TvIcon],
  templateUrl: './input-sheet.html',
  styleUrl: './input-sheet.css',
})
export class InputSheet {
  private readonly inputs = inject(TvInputs);
  protected readonly store = inject(TvStore);
  /** A folha terminou o que veio fazer. */
  readonly done = output<void>();

  protected readonly list = signal<TvInputList | null>(null);
  /** O id da entrada a caminho. */
  protected readonly going = signal<string | null>(null);
  protected readonly failure = signal<string | null>(null);
  protected readonly menuKey = this.inputs.menuKey;
  protected readonly loading = computed(() => this.list() === null && this.failure() === null);
  protected readonly label = inputLabel;
  private alive = true;
  private again: () => Promise<void> = () => this.load();

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.alive = false));
    void this.load();
  }

  /** O conector, quando a linha já mostra o nome que a pessoa deu. */
  protected port(input: TvInput): string | null {
    const port = inputPort(input);
    return port === inputLabel(input) ? null : port;
  }

  protected retry(): void {
    void this.again();
  }

  protected async pick(input: TvInput): Promise<void> {
    if (this.going() !== null || !this.store.canSend()) return;
    this.going.set(input.id);
    this.again = () => this.pick(input);
    if (await this.run(() => this.inputs.select(input.id))) this.done.emit();
    if (this.alive) this.going.set(null);
  }

  /** O menu de entradas da própria TV; o aviso de uma falha é o das teclas. */
  protected openMenu(): void {
    void this.store.sendKey('INPUT');
    this.done.emit();
  }

  private async load(): Promise<void> {
    this.again = () => this.load();
    this.list.set(null);
    await this.run(async () => {
      const list = await this.inputs.list();
      if (this.alive) this.list.set(list);
    });
  }

  /** `true` se deu certo com a folha ainda aberta. */
  private async run(work: () => Promise<void>): Promise<boolean> {
    this.failure.set(null);
    try {
      await work();
      return this.alive;
    } catch (error) {
      if (this.alive) this.failure.set(describeFailure(error).message);
      return false;
    }
  }
}
