import { Component, input, viewChild } from '@angular/core';
import { AuthBanner, AuthCountdown, AuthNotice } from './auth-notice';

/** The place of the notice of an invite: a new element for each role, so the "ready" that ends a wait is also announced. */
@Component({
  selector: 'app-auth-messages',
  imports: [AuthNotice],
  host: { 'aria-live': 'polite' },
  template: `
    @if (banner(); as notice) {
      @if (notice.role === 'alert') {
        <app-auth-notice
          [tone]="notice.tone"
          [role]="'alert'"
          [icon]="notice.icon"
          [heading]="notice.heading"
          [detail]="notice.detail"
          [countdown]="notice.waiting ? countdown() : null"
        />
      } @else {
        <app-auth-notice
          [tone]="notice.tone"
          [role]="'status'"
          [icon]="notice.icon"
          [heading]="notice.heading"
        />
      }
    }
  `,
  styles: `
    :host {
      display: block;
    }
    app-auth-notice {
      margin-bottom: var(--space-4);
    }
    @media (max-height: 700px) and (max-width: 559px) {
      app-auth-notice {
        margin-bottom: var(--space-3);
      }
    }
  `,
})
export class AuthMessages {
  private readonly notice = viewChild(AuthNotice);
  readonly banner = input.required<AuthBanner | null>();
  readonly countdown = input<AuthCountdown | null>(null);

  focus(): void {
    this.notice()?.focus();
  }
}
