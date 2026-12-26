import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Router } from '@angular/router';
import { PcSharing } from '../data/pc-sharing';
import { PcPowerWindow } from './power.page';

/** `/pc/energia`: a janela de energia do cabeçalho, já aberta. Fechá-la leva ao controle, e o endereço sai junto. */
@Component({
  selector: 'app-pc-power-address-page',
  imports: [PcPowerWindow],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (sharing.can('power')) {
      <app-pc-power-window (closed)="router.navigateByUrl('/pc', { replaceUrl: true })" />
    }
  `,
})
export class PowerAddressPage {
  protected readonly sharing = inject(PcSharing);
  protected readonly router = inject(Router);
  /** The power window tells its own failures: the shell does not repeat them. */
  readonly tellsFailures = true;
}
