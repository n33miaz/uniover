import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { PcSharing } from '../data/pc-sharing';
import { PcStore } from '../data/pc-store';
import { PcPadSettingsSheet } from '../ui/pad-settings-sheet';
import { PcIcon } from '../ui/pc-icon';
import { PcPowerWindow } from './power.page';

/**
 * Mais: uma linha larga por assunto, sem texto explicativo. Energia abre a janela de energia por cima, a
 * mesma do cabeçalho do controle, e Ajustes abre a folha de ajustes do mouse. A área de transferência só aparece para um PC que a declara.
 */
@Component({
  selector: 'app-pc-more-page',
  imports: [RouterLink, PcIcon, PcPadSettingsSheet, PcPowerWindow],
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
      @if (sharing.can('power')) {
        <li>
          <button
            type="button"
            class="ui-row"
            [attr.aria-haspopup]="'dialog'"
            (click)="powerOpen.set(true)"
          >
            <app-pc-icon name="power" />
            <span class="ui-row-text ui-row-title" i18n="@@pc.more.power">Energia</span>
            <svg class="chevron" viewBox="0 0 24 24" aria-hidden="true">
              <path [attr.d]="'M9 6l6 6-6 6'" />
            </svg>
          </button>
        </li>
      }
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

    @if (powerOpen() && sharing.can('power')) {
      <app-pc-power-window (closed)="closePower()" />
    }
    @if (settingsOpen()) {
      <app-pc-pad-settings-sheet (closed)="settingsOpen.set(false)" />
    }
  `,
  styleUrl: '../ui/pc-rows.css',
})
export class MorePage {
  protected readonly store = inject(PcStore);
  protected readonly sharing = inject(PcSharing);
  /** The only commands of this page are the ones of the power window, which tells its failures: the shell does not repeat them. */
  readonly tellsFailures = true;
  protected readonly settingsOpen = signal(false);
  private readonly router = inject(Router);
  /** `/pc/energia` is this page with the power window already open. */
  private readonly atPower = inject(ActivatedRoute).snapshot.data['power'] === true;
  protected readonly powerOpen = signal(this.atPower);

  constructor() {
    // The window is over once the power is taken back: it does not open again by itself. The shell leaves its address.
    effect(() => {
      if (!this.sharing.can('power')) untracked(() => this.powerOpen.set(false));
    });
  }

  protected closePower(): void {
    this.powerOpen.set(false);
    // The address of the window leaves with it.
    if (this.atPower) void this.router.navigateByUrl('/pc/mais', { replaceUrl: true });
  }
}
