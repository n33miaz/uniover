import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { PressFx } from '../../../shared/ui/press-fx';

/** `pinned`: alto e pintado; `plain`: desenho em cima do nome; `row`: desenho ao lado do nome. */
export type PcTileVariant = 'pinned' | 'plain' | 'row';

/**
 * O ladrilho do controle do PC: desenho, nome e, quando há, a tecla pequena embaixo. Fica no próprio `<button>` de quem o usa
 * (`<button app-pc-tile>Nome</button>`), que decide o que o toque manda e quando ele desliga; aqui só está a aparência. Um
 * desenho que não é de traço (o selo de um favorito, um dígito) entra com `tileMark`, antes do nome. A luz do toque é a de `press-light.css`, que
 * quem o usa inclui nos próprios estilos.
 */
@Component({
  selector: 'app-pc-tile, [app-pc-tile]',
  changeDetection: ChangeDetectionStrategy.OnPush,
  hostDirectives: [{ directive: PressFx, inputs: ['pressHoldMs'] }],
  host: {
    '[class.pinned]': "variant() === 'pinned'",
    '[class.row]': "variant() === 'row'",
    '[class.on]': 'pressed()',
    '[attr.aria-pressed]': 'pressed()',
  },
  template: `
    @if (icon(); as d) {
      <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path [attr.d]="d" /></svg>
    }
    <ng-content select="[tileMark]" />
    <span class="name"><ng-content /></span>
    @if (keys(); as text) {
      <span class="keys">{{ text }}</span>
    }
  `,
  styleUrl: './pc-tile.css',
})
export class PcTile {
  readonly icon = input<string>();
  readonly keys = input('');
  /** Ligado ou desligado; `null` para o que não é de ligar. */
  readonly pressed = input<boolean | null>(null);
  readonly variant = input<PcTileVariant>('plain');
}
