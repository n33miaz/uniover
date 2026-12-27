import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { registerUnsavedWork } from '../../core/pwa/unsaved-work';
import { ClimateStore } from './climate-store';

/** How to connect the account of the maker. The token lives in this field until it is sent, and nowhere else. */
@Component({
  selector: 'app-climate-connect',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (error(); as text) {
      <p class="ui-notice bad" role="alert">{{ text }}</p>
    } @else if (store.connection() === 'refused') {
      <p class="ui-notice bad" role="alert" i18n="@@climate.refused">
        A marca não aceita mais o token guardado. Crie outro.
      </p>
    }
    <h2 i18n="@@climate.connect.title">Conectar o Ar</h2>
    <ol class="ui-group">
      <li class="ui-row">
        <span class="ui-tile" aria-hidden="true">{{ 1 }}</span>
        <span class="ui-row-text">
          <span i18n="@@climate.connect.step-open">
            Abra
            <a
              href="https://connect-pat.lgthinq.com"
              target="_blank"
              [attr.rel]="'noopener noreferrer'"
              >connect-pat.lgthinq.com</a
            >
            e entre com a conta do aplicativo da marca.
          </span>
        </span>
      </li>
      <li class="ui-row">
        <span class="ui-tile" aria-hidden="true">{{ 2 }}</span>
        <span class="ui-row-text" i18n="@@climate.connect.step-create"
          >Crie um token com todas as permissões.</span
        >
      </li>
      <li class="ui-row">
        <span class="ui-tile" aria-hidden="true">{{ 3 }}</span>
        <span class="ui-row-text" i18n="@@climate.connect.step-paste"
          >Copie o token e cole aqui.</span
        >
      </li>
    </ol>
    <form (submit)="send($event)">
      <div class="ui-field">
        <label for="climate-token" i18n="@@climate.connect.token">Token</label>
        <input
          id="climate-token"
          class="ui-input"
          type="password"
          autocomplete="off"
          [value]="token()"
          (input)="token.set($any($event.target).value)"
        />
      </div>
      <div class="ui-field">
        <label for="climate-country" i18n="@@climate.connect.country">País (duas letras)</label>
        <input
          id="climate-country"
          class="ui-input country"
          type="text"
          autocomplete="off"
          maxlength="2"
          [value]="country()"
          (input)="country.set($any($event.target).value)"
        />
      </div>
      <button type="submit" class="ui-btn primary block" [disabled]="busy() || !ready()">
        <span i18n="@@climate.connect.send">Conectar</span>
      </button>
    </form>
  `,
  styles: `
    :host,
    form {
      display: flex;
      flex-direction: column;
      gap: var(--space-4);
    }
    h2,
    p {
      margin: 0;
    }
    h2 {
      font-size: var(--fs-title);
      text-align: center;
    }
    .ui-tile {
      font-weight: 700;
    }
    a {
      color: var(--a-accent-ink);
      font-weight: 650;
    }
    .country {
      text-transform: uppercase;
    }
  `,
})
export class ClimateConnect {
  protected readonly store = inject(ClimateStore);
  protected readonly token = signal('');
  protected readonly country = signal('BR');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  constructor() {
    registerUnsavedWork(() => this.token() !== '');
  }

  protected ready(): boolean {
    return this.token().trim() !== '' && /^[a-z]{2}$/i.test(this.country().trim());
  }

  protected async send(event: Event): Promise<void> {
    event.preventDefault();
    if (this.busy() || !this.ready()) return;
    this.busy.set(true);
    this.error.set(null);
    const failure = await this.store.connect(
      this.token().trim(),
      this.country().trim().toUpperCase(),
    );
    this.busy.set(false);
    if (failure === null) this.token.set('');
    this.error.set(failure);
  }
}
