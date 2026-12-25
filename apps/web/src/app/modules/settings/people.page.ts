import { Component } from '@angular/core';
import { GuestsSection } from './guests-section';

/**
 * Pessoas (só do administrador): quem já entrou, os convites abertos, o convite de uma nova pessoa e o que cada uma
 * pode ver e fazer. A rota tem o guarda de papel e a seção só carrega para o administrador.
 */
@Component({
  selector: 'app-people-page',
  host: { 'data-screen-ready': 'settings-data' },
  imports: [GuestsSection],
  template: `<app-guests-section class="ui-rise" />`,
  styles: `
    :host {
      display: block;
      max-width: var(--col-read);
      margin-inline: auto;
    }
  `,
})
export class PeoplePage {}
