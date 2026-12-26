import { ChangeDetectionStrategy, Component } from '@angular/core';
import { PcShortcutPanel } from '../ui/shortcut-panel';

/** A aba Atalhos: na própria tela, o mesmo painel que a folha do ⚡ mostra sobre o mouse. */
@Component({
  selector: 'app-pc-shortcuts-page',
  imports: [PcShortcutPanel],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-pc-shortcut-panel />`,
})
export class ShortcutsPage {}
