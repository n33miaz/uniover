import { Component, computed, inject, input, output } from '@angular/core';
import { SessionState } from '../../core/session/session-state';
import { AccountSwitch } from './account-switch';

/**
 * De quem é o computador: quem aprova fica com ele. `will`, antes de aprovar; `is`, depois, com quem pode usá-lo; `signed`,
 * quando não há computador e só importa a conta aberta. Sem a conta carregada não há nome a dizer, e nada aparece.
 */
@Component({
  selector: 'app-pc-owner',
  template: `
    @if (account(); as who) {
      <p class="owner-name">
        @switch (state()) {
          @case ('will') {
            <ng-container i18n="@@devices.owner.will"
              >Este computador será de <strong>{{ who.name }}</strong></ng-container
            >
          }
          @case ('is') {
            <ng-container i18n="@@devices.owner.is"
              >Este computador agora é de <strong>{{ who.name }}</strong></ng-container
            >
          }
          @case ('signed') {
            <ng-container i18n="@@devices.owner.signed"
              >Você entrou como <strong>{{ who.name }}</strong></ng-container
            >
          }
        }
      </p>
      <p class="email">{{ who.email }}</p>
      @if (state() === 'is') {
        @if (canShare()) {
          <p class="access" i18n="@@devices.owner.access-share">
            Só esta conta e quem você incluir em Compartilhar, na tela Dispositivos, podem usar este
            computador.
          </p>
        } @else {
          <p class="access" i18n="@@devices.owner.access">
            Só esta conta pode usar este computador.
          </p>
        }
      } @else if (canSwitch()) {
        <button
          type="button"
          class="switch"
          [disabled]="busy() || leaving()"
          (click)="switchAccount.emit()"
          i18n="@@devices.owner.switch"
        >
          Não é você? Troque de conta
        </button>
      }
    }
  `,
  styles: `
    :host {
      display: block;
      font-size: var(--fs-small);
      line-height: 1.5;
    }
    p {
      margin: 0;
      overflow-wrap: anywhere;
      text-wrap: pretty;
    }
    .owner-name {
      color: var(--a-ink);
      font-weight: 600;
    }
    strong {
      font-weight: 750;
    }
    .email,
    .access {
      color: var(--a-ink2);
    }
    .access {
      margin-top: var(--space-2);
    }
    .switch {
      min-height: var(--tap);
      padding: 0;
      border: 0;
      background: none;
      color: var(--a-accent-ink);
      font: inherit;
      font-weight: 650;
      text-decoration: underline;
      text-underline-offset: 3px;
      cursor: pointer;
    }
    .switch:disabled {
      opacity: 0.55;
      cursor: default;
    }
    .switch:focus-visible {
      outline: 2px solid var(--a-accent);
      outline-offset: 2px;
      border-radius: var(--radius-xs);
    }
  `,
})
export class PcOwner {
  private readonly session = inject(SessionState);

  readonly state = input<'will' | 'is' | 'signed'>('will');
  /** Falso quando o pedido já saiu com esta conta: sair dela não o traria de volta. */
  readonly canSwitch = input(true);
  readonly busy = input(false);
  readonly switchAccount = output<void>();

  protected readonly leaving = inject(AccountSwitch).leaving;
  protected readonly account = computed(() => {
    const user = this.session.user();
    return user && { name: user.displayName.trim() || user.email, email: user.email };
  });
  /** Só quem controla o PC tem o botão de compartilhar em Dispositivos. */
  protected readonly canShare = computed(
    () => this.session.knownPermissions()?.includes('module:pc') ?? true,
  );
}
