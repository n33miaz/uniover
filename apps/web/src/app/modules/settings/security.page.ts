import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AdminMark } from '../../shared/ui/admin-mark';
import { SessionState } from '../../core/session/session-state';
import { PasswordSection } from './password-section';
import { QrApprovalSection } from './qr-approval-section';
import { SecuritySection } from './security-section';
import { revealFragment } from './reveal-fragment';
import { SettingsGlyph } from './settings-glyph';
import { SETTINGS_TITLES } from './settings-titles';
import { SessionsSection } from './sessions-section';
import { TotpSection } from './totp-section';
import { RecoveryCodeSection } from './recovery-code-section';

/**
 * Segurança pessoal. Toda conta pode trocar a senha e cuidar das próprias sessões e passkeys; o atalho da Siri é só do dono.
 */
@Component({
  selector: 'app-security-page',
  imports: [
    PasswordSection,
    SecuritySection,
    QrApprovalSection,
    SessionsSection,
    TotpSection,
    RecoveryCodeSection,
    RouterLink,
    AdminMark,
    SettingsGlyph,
  ],
  template: `
    <app-sessions-section class="ui-rise" />
    <div class="password ui-rise">
      <app-password-section />
      <app-recovery-code-section />
    </div>
    <app-security-section class="ui-rise" />
    <app-totp-section class="ui-rise" />
    <app-qr-approval-section class="ui-rise" />
    @if (isOwner()) {
      <ul class="ui-group ui-rise">
        <li>
          <a class="ui-row" routerLink="/ajustes/seguranca/siri">
            <span class="ui-tile"><app-settings-glyph name="tv" /></span>
            <span class="ui-row-text">
              <span class="ui-row-title">{{ siriTitle }}<app-admin-mark /></span>
            </span>
            <app-settings-glyph class="chev" name="chevron" />
          </a>
        </li>
      </ul>
    }
  `,
  styleUrl: './settings-shared.css',
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: var(--space-6);
      max-width: var(--col-read);
      margin-inline: auto;
    }

    .password {
      display: flex;
      flex-direction: column;
      gap: var(--space-2);
    }

    app-admin-mark {
      margin-left: var(--space-2);
    }
  `,
})
export class SecurityPage {
  private readonly session = inject(SessionState);

  constructor() {
    revealFragment();
  }

  protected readonly siriTitle = SETTINGS_TITLES.siri;
  protected readonly isOwner = computed(() => this.session.role() === 'owner');
}
