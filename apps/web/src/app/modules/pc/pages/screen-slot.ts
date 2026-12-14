import { ChangeDetectionStrategy, Component } from '@angular/core';

/**
 * The `/pc/tela` route: the screen itself is the layer the module shell keeps mounted (warm) under the outlet, so this
 * page only claims the full height for it.
 */
@Component({
  selector: 'app-pc-screen-slot',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '',
})
export class ScreenSlotPage {
  readonly fillsScreen = true;
}
