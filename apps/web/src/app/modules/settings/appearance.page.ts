import { Component, afterNextRender, signal } from '@angular/core';
import { InstallHintRow } from '../../core/pwa/install-hint-row';
import { RenewIconRow } from '../../core/pwa/renew-icon-row';
import { SettingsPageSkeleton } from './settings-page-skeleton';
import { ThemeSegment } from './theme-segment';

/**
 * Aparência: o tema (claro, escuro ou o do aparelho), com o mesmo cartão do alto de Configurações, e o atalho de
 * instalação. A escolha dos módulos fica em Personalizar, junto da ordem da Início, para não oferecer a mesma decisão em
 * dois lugares. Tudo vale só neste aparelho e serve a todos os papéis.
 */
@Component({
  selector: 'app-appearance-page',
  imports: [InstallHintRow, RenewIconRow, SettingsPageSkeleton, ThemeSegment],
  templateUrl: './appearance.page.html',
  styleUrls: ['./settings-shared.css', './appearance.page.css'],
})
export class AppearancePage {
  protected readonly loading = signal(true);

  constructor() {
    // A forma local ocupa o primeiro quadro da rota preguiçosa; a preferência já está no aparelho no quadro seguinte.
    afterNextRender(() => this.loading.set(false));
  }
}
