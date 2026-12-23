import { Component, inject } from '@angular/core';
import { ShellUpdate } from './shell-update.service';

/** Notice of a newer Android app. The link opens another host, which the app hands to the phone's browser. */
@Component({
  selector: 'app-shell-update-banner',
  template: `
    <div role="status">
      @if (update.notice(); as notice) {
        <div class="ui-collapse" [animate.leave]="'leaving'">
          <div class="ui-collapse-inner">
            <div class="banner">
              <span class="text" i18n="@@app-shell.update-available"
                >Nova versão do app disponível</span
              >
              @if (!notice.required) {
                <button type="button" class="later ui-tap" (click)="update.dismiss()">
                  <span i18n="@@app-shell.update-later">Agora Não</span>
                </button>
              }
              <a class="action ui-tap" [href]="notice.url" target="_blank">
                <span i18n="@@app-shell.update-download">Baixar</span>
              </a>
            </div>
          </div>
        </div>
      }
    </div>
  `,
  styles: `
    .banner {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 8px var(--gutter);
      background: var(--a-accent-soft);
      color: var(--a-ink);
      border-bottom: 1px solid var(--a-line);
    }
    .text {
      flex: 1;
    }
    .later,
    .action {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 44px;
      min-width: 44px;
      border: 0;
      border-radius: var(--radius);
      font: inherit;
      font-weight: 600;
      cursor: pointer;
    }
    .later {
      padding: 0 8px;
      background: transparent;
      color: var(--a-ink);
    }
    .action {
      padding: 0 16px;
      background: var(--a-accent);
      color: var(--a-on-accent);
      text-decoration: none;
    }
  `,
})
export class ShellUpdateBanner {
  protected readonly update = inject(ShellUpdate);
}
