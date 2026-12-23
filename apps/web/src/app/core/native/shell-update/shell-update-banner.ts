import { Component, inject } from '@angular/core';
import { ShellUpdate } from './shell-update.service';

/** Shown only to an Android app too old to work (`ShellUpdate`). The link opens another host, which the app hands to the phone's browser. */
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
    .action {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 44px;
      min-width: 44px;
      padding: 0 16px;
      border: 0;
      border-radius: var(--radius);
      font: inherit;
      font-weight: 600;
      cursor: pointer;
      background: var(--a-accent);
      color: var(--a-on-accent);
      text-decoration: none;
    }
  `,
})
export class ShellUpdateBanner {
  protected readonly update = inject(ShellUpdate);
}
