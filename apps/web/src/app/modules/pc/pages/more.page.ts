import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PcStore } from '../data/pc-store';
import { PcPadSettingsSheet } from '../ui/pad-settings-sheet';
import { PcIcon } from '../ui/pc-icon';

/**
 * Mais: uma linha larga por assunto, sem texto explicativo. Energia leva à tela dela (as confirmações continuam lá) e
 * Ajustes abre a folha de ajustes do mouse. A área de transferência só aparece para um PC que a declara.
 */
@Component({
  selector: 'app-pc-more-page',
  imports: [RouterLink, PcIcon, PcPadSettingsSheet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ul class="ui-group">
      <li>
        <a class="ui-row" routerLink="/pc/controles">
          <app-pc-icon name="apps" />
          <span class="ui-row-text ui-row-title" i18n="@@pc.menu.apps">Controles de Apps</span>
          <svg class="chevron" viewBox="0 0 24 24" aria-hidden="true">
            <path [attr.d]="'M9 6l6 6-6 6'" />
          </svg>
        </a>
      </li>
      <li>
        <a class="ui-row" routerLink="/pc/energia">
          <app-pc-icon name="power" />
          <span class="ui-row-text ui-row-title" i18n="@@pc.more.power">Energia</span>
          <svg class="chevron" viewBox="0 0 24 24" aria-hidden="true">
            <path [attr.d]="'M9 6l6 6-6 6'" />
          </svg>
        </a>
      </li>
      @if (store.supportsClipboard()) {
        <li>
          <a class="ui-row" routerLink="/pc/area-de-transferencia">
            <app-pc-icon name="clipboard" />
            <span class="ui-row-text ui-row-title" i18n="@@pc.menu.clipboard"
              >Área de Transferência</span
            >
            <svg class="chevron" viewBox="0 0 24 24" aria-hidden="true">
              <path [attr.d]="'M9 6l6 6-6 6'" />
            </svg>
          </a>
        </li>
      }
      <li>
        <button type="button" class="ui-row" (click)="settingsOpen.set(true)">
          <app-pc-icon name="options" />
          <span class="ui-row-text ui-row-title" i18n="@@pc.more.settings">Ajustes</span>
          <svg class="chevron" viewBox="0 0 24 24" aria-hidden="true">
            <path [attr.d]="'M9 6l6 6-6 6'" />
          </svg>
        </button>
      </li>
    </ul>

    @if (settingsOpen()) {
      <app-pc-pad-settings-sheet (closed)="settingsOpen.set(false)" />
    }
  `,
  styleUrl: '../ui/pc-rows.css',
})
export class MorePage {
  protected readonly store = inject(PcStore);
  protected readonly settingsOpen = signal(false);
}
