import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';
import { PressFx } from '../../../shared/ui/press-fx';
import { PcArmedPills } from './armed-pills';
import { PcIcon } from './pc-icon';
import { PcShortcutGrid } from './shortcut-grid';

/**
 * O que a aba Atalhos e a folha do ⚡ mostram igual: o título, as teclas armadas, o lápis (tocar fixa ou solta, em vez de
 * enviar), a grade e a linha que leva à Mídia. Na folha o cabeçalho gruda no topo e traz o X.
 */
@Component({
  selector: 'app-pc-shortcut-panel',
  imports: [PcArmedPills, PcIcon, PcShortcutGrid, PressFx],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="head" [class.sticky]="closable()">
      <h2 #title id="pc-shortcuts-title" tabindex="-1">
        @if (editing()) {
          <ng-container i18n="@@pc.sc.edit-title">Toque para fixar</ng-container>
        } @else {
          <ng-container i18n="@@pc.sc.title">Atalhos</ng-container>
        }
      </h2>
      <button
        type="button"
        class="icon"
        appPressFx
        [pressHoldMs]="0"
        [class.on]="editing()"
        [attr.aria-pressed]="editing()"
        aria-label="Editar fixados"
        i18n-aria-label="@@pc.sc.edit"
        (click)="editing.set(!editing())"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path [attr.d]="'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4'" />
        </svg>
      </button>
      @if (closable()) {
        <button
          type="button"
          class="icon"
          appPressFx
          aria-label="Fechar"
          i18n-aria-label="@@pc.sc.close"
          (click)="dismissed.emit()"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path [attr.d]="'M6 6l12 12M18 6 6 18'" />
          </svg>
        </button>
      }
      <!-- Numa linha só delas: quatro armadas não cabem ao lado do título. -->
      <app-pc-armed-pills [fallback]="title" />
    </header>
    <app-pc-shortcut-grid [editing]="editing()" (began)="dismissed.emit()" />
    <button type="button" class="media ui-row" (click)="media.emit()">
      <app-pc-icon name="media" />
      <span class="ui-row-text ui-row-title" i18n="@@pc.sc.media"
        >Vídeo e slides ficam em Mídia</span
      >
      <app-pc-icon class="chevron" name="right" />
    </button>
  `,
  styleUrls: ['./press-light.css', './shortcut-sheet.css', './shortcut-panel.css'],
})
export class PcShortcutPanel {
  /** Está numa folha: tem o X, e o cabeçalho fica à vista enquanto a grade rola. */
  readonly closable = input(false);
  /** O X, ou um atalho que continua depois do toque e precisa da tela livre (o "Trocar Janela" segurou o Alt). */
  readonly dismissed = output<void>();
  /** A linha de Mídia: quem tem o painel sabe se ela é uma página ou uma folha por cima. */
  readonly media = output<void>();
  protected readonly editing = signal(false);
}
