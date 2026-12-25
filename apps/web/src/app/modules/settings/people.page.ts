import { Component, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { map } from 'rxjs';
import { GuestsSection } from './guests-section';
import { PersonPage } from './person-page';

/**
 * Pessoas (do dono e de quem administra pessoas): quem já entrou, os convites abertos, o convite de uma nova pessoa e o que
 * cada uma pode ver e fazer. Com `?pessoa=<id>` mostra uma pessoa só, na mesma rota e com o mesmo guarda. A seção só carrega
 * para quem administra pessoas.
 */
@Component({
  selector: 'app-people-page',
  host: { 'data-screen-ready': 'settings-data' },
  imports: [GuestsSection, PersonPage],
  template: `
    @if (person(); as id) {
      <app-person-page class="ui-rise" [personId]="id" />
    } @else {
      <app-guests-section class="ui-rise" />
    }
  `,
  styles: `
    :host {
      display: block;
      max-width: var(--col-read);
      margin-inline: auto;
    }
  `,
})
export class PeoplePage {
  protected readonly person = toSignal(
    inject(ActivatedRoute).queryParamMap.pipe(map((params) => params.get('pessoa'))),
  );
}
