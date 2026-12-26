import { PcAvailability } from '../../../core/modules/pc-availability';
import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { PcInput } from '../data/pc-input';
import { keysText, shortcutById, type PcShortcut } from '../data/pc-shortcuts';
import { PcStore } from '../data/pc-store';
import { PcTile } from './pc-tile';
import { shortcutLabel } from './shortcut-labels';

/**
 * Uma fileira de atalhos do catálogo (os do Vídeo e os da Apresentação), em grade: o nome do que fazem e a tecla pequena
 * embaixo. O catálogo (`pc-shortcuts`) é a única tabela de teclas: aqui só entram ids dele. Cada toque manda a tecla com os
 * modificadores do próprio atalho e NADA mais: as teclas armadas na tela do mouse não valem aqui (quem toca "Voltar 5 s" não
 * quer um Ctrl+Seta), e com o Alt do "Trocar janela" segurado os botões ficam desligados (sairia Alt+tecla). O que precisa de `pc.key.v2` some num PC que não a declarou, como na lista de atalhos.
 */
@Component({
  selector: 'app-pc-shortcut-cells',
  imports: [PcTile],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[style.--cols]': 'columns()' },
  template: `
    @for (item of items(); track item.id) {
      <button
        type="button"
        class="cell"
        app-pc-tile
        [keys]="keys(item)"
        [attr.data-shortcut]="item.id"
        [disabled]="!store.canSend() || input.held()"
        (click)="send(item)"
      >
        {{ label(item) }}
      </button>
    }
  `,
  styleUrl: './press-light.css',
  styles: `
    :host {
      display: grid;
      grid-template-columns: repeat(var(--cols, 3), minmax(0, 1fr));
      gap: var(--space-2);
    }
  `,
})
export class PcShortcutCells {
  private readonly pcStatus = inject(PcAvailability).status;
  protected readonly store = inject(PcStore);
  protected readonly input = inject(PcInput);

  /** Os ids do catálogo, na ordem em que aparecem. */
  readonly ids = input.required<readonly string[]>();
  /** Quantas colunas (o texto cabe em duas linhas). */
  readonly columns = input(3);
  /** Um toque saiu para o PC. */
  readonly used = output<string>();

  protected readonly items = computed<readonly PcShortcut[]>(() =>
    this.ids()
      .map((id) => shortcutById(id))
      .filter(
        (shortcut): shortcut is PcShortcut =>
          shortcut !== undefined &&
          shortcut.action.kind === 'keys' &&
          (!shortcut.needs || this.store.supportsKeyV2()),
      ),
  );

  protected label(item: PcShortcut): string {
    return shortcutLabel(item.id);
  }

  protected keys(item: PcShortcut): string {
    return keysText(item, this.pcStatus()?.system);
  }

  protected send(item: PcShortcut): void {
    if (item.action.kind !== 'keys') return;
    if (this.input.plain(item.action.key, item.action.modifiers)) this.used.emit(item.id);
  }
}
