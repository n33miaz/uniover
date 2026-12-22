import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { SessionState } from '../../core/session/session-state';
import { PasswordSection } from './password-section';
import { SecuritySection } from './security-section';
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
    SessionsSection,
    TotpSection,
    RecoveryCodeSection,
    RouterLink,
    SettingsGlyph,
  ],
  template: `
    <app-password-section class="ui-rise" />
    <app-recovery-code-section class="ui-rise" />
    <app-totp-section class="ui-rise" />
    <app-sessions-section class="ui-rise" />
    <app-security-section class="ui-rise" />
    @if (isOwner()) {
      <ul class="ui-group siri ui-rise">
        <li>
          <a class="ui-row" routerLink="/ajustes/seguranca/siri">
            <span class="ui-tile"><app-settings-glyph name="tv" /></span>
            <span class="ui-row-text">
              <span class="ui-row-title">{{ siriTitle }}</span>
            </span>
            <app-settings-glyph class="chev" name="chevron" />
          </a>
        </li>
      </ul>
    }
  `,
  styles: `
    :host {
      display: block;
      max-width: 40rem;
      margin-inline: auto;
    }

    .siri {
      margin-block: var(--space-4) 0;
      padding: 0;
      list-style: none;
    }

    .ui-row-title {
      font-weight: 650;
    }

    .chev {
      --glyph-size: 20px;
      margin-left: auto;
      color: var(--a-ink3);
    }
  `,
})
export class SecurityPage {
  private readonly session = inject(SessionState);

  protected readonly siriTitle = SETTINGS_TITLES.siri;
  protected readonly isOwner = computed(() => this.session.role() === 'owner');
}
