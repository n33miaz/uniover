import { Component, inject, signal } from '@angular/core';
import { AppIdentityNotice } from './app-identity-notice';
import { isIos } from './install-env';
import { INSTALL_ENV } from './install-hint.service';
import { RenewIconSheet } from './renew-icon-sheet';

/** Strokes on a 24 grid: two arrows that go round. */
const RENEW_ICON = [
  'M20 11a8 8 0 0 0-14.3-4L4 9',
  'M4 4v5h5',
  'M4 13a8 8 0 0 0 14.3 4L20 15',
  'M20 20v-5h-5',
] as const;

/**
 * The row "Atualizar Nome e Ícone", only in an old installation of an iPhone or iPad: there only a new icon shows the new
 * name, and the app of the new icon starts signed out. Nothing is asked for by itself (ADR 0055).
 */
@Component({
  selector: 'app-renew-icon-row',
  imports: [RenewIconSheet],
  host: { '[hidden]': '!app' },
  template: `
    @if (app) {
      <div class="ui-group">
        <button type="button" class="ui-row" (click)="open.set(true)">
          <span class="ui-tile" aria-hidden="true">
            <svg
              viewBox="0 0 24 24"
              width="22"
              height="22"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              @for (d of icon; track d) {
                <path [attr.d]="d" />
              }
            </svg>
          </span>
          <span class="ui-row-text">
            <span class="ui-row-title" i18n="@@renew-icon.title">Atualizar Nome e Ícone</span>
            <span class="ui-row-sub" i18n="@@renew-icon.sub">Sem digitar a senha no app novo</span>
          </span>
        </button>
      </div>
      @if (open()) {
        <app-renew-icon-sheet [app]="app" (closed)="open.set(false)" />
      }
    }
  `,
  styles: `
    :host {
      display: block;
      flex: none;
    }
    :host([hidden]) {
      display: none;
    }
  `,
})
export class RenewIconRow {
  protected readonly app = isIos(inject(INSTALL_ENV))
    ? inject(AppIdentityNotice).outdatedApp
    : null;
  protected readonly icon = RENEW_ICON;
  protected readonly open = signal(false);
}
