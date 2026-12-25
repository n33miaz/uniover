import { Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TvHelpGuides } from '../data/tv-help-guides';
import { TourService } from '../../../shared/ui/tour/tour.service';
import { AdminMark } from '../../../shared/ui/admin-mark';
import { TvIcon } from '../../../shared/ui/tv-icon';
import { TV_TOUR } from '../tour/tv-tour';
import { TvPanel } from './tv-panel';

/**
 * O conteúdo da folha "Ajuda" (vai dentro de um `TvPanel`): uma linha para cada guia que a conta pode abrir. Abrir um guia
 * leva a outra tela, que desmonta a do controle e com ela esta folha. "Ver o Tour" fecha a folha e mostra o tour no controle.
 */
@Component({
  selector: 'app-tv-help',
  imports: [AdminMark, RouterLink, TvIcon],
  template: `
    <div class="ui-group">
      @for (guide of guides.list(); track guide.route) {
        <a class="ui-row" [routerLink]="guide.route">
          <span class="ui-tile"><app-tv-icon name="info" /></span>
          <span class="ui-row-text">
            <span class="ui-row-title">{{ guide.label }}</span>
          </span>
          @if (guide.admin) {
            <app-admin-mark />
          }
        </a>
      }
      @if (hasTour) {
        <button type="button" class="ui-row" (click)="openTour()">
          <span class="ui-tile"><app-tv-icon name="play" /></span>
          <span class="ui-row-text">
            <span class="ui-row-title" i18n="@@tv.help.tour">Ver o Tour</span>
          </span>
          @if (unfinished) {
            <span class="ui-dot" aria-hidden="true"></span>
          }
        </button>
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
    }
    .ui-dot {
      color: var(--a-accent);
    }
  `,
})
export class TvHelp {
  protected readonly guides = inject(TvHelpGuides);
  private readonly tours = inject(TourService);
  private readonly panel = inject(TvPanel, { optional: true });
  protected readonly hasTour = this.guides.hasTour();
  protected readonly unfinished = this.tours.unfinished(TV_TOUR);

  protected openTour(): void {
    this.tours.request(TV_TOUR);
    this.panel?.close();
  }
}
