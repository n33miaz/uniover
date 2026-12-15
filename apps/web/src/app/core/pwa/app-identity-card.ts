import { Component, inject } from '@angular/core';
import { AppIdentityNotice } from './app-identity-notice';

/**
 * Cartão de uma vez quando o app instalado ganhou outro nome ou ícone (quem decide é o `AppIdentityNotice`). Não cobre a
 * tela: fica no pé, acima da barra do sistema, e some com "Entendi".
 */
@Component({
  selector: 'app-identity-card',
  template: `
    @if (notice.pending(); as platform) {
      <section class="card" role="region" aria-labelledby="app-identity-title">
        <h2 id="app-identity-title" i18n="@@pwa.identity-title">O app tem nome e ícone novos</h2>
        @if (platform === 'android') {
          <p i18n="@@pwa.identity-android">
            Para ver os novos na tela inicial, abra o menu de três pontos (⋮) do Chrome e toque em
            "Revisar atualização do app". É um toque só.
          </p>
        } @else {
          <p i18n="@@pwa.identity-ios">
            O iPhone guarda o nome e o ícone de quando o app foi adicionado. Para ver os novos,
            toque e segure o ícone do app, escolha "Remover App" e adicione de novo pelo Safari:
            Compartilhar e "Adicionar à Tela de Início". Talvez seja preciso entrar na conta de
            novo.
          </p>
        }
        <div class="choices">
          <button
            type="button"
            class="action ui-tap"
            (click)="notice.dismiss()"
            i18n="@@pwa.identity-dismiss"
          >
            Entendi
          </button>
        </div>
      </section>
    }
  `,
  styles: `
    .card {
      position: fixed;
      inset-inline: var(--gutter);
      bottom: calc(var(--gutter) + env(safe-area-inset-bottom, 0px));
      z-index: 900;
      max-width: 28rem;
      margin-inline: auto;
      padding: 16px;
      border: 1px solid var(--a-line);
      border-radius: var(--radius);
      background: var(--a-surface);
      color: var(--a-ink);
      box-shadow: 0 8px 24px color-mix(in srgb, var(--a-ink) 18%, transparent);
    }
    h2 {
      margin: 0 0 8px;
      font-size: var(--fs-title);
    }
    p {
      margin: 0 0 12px;
      font-size: var(--fs-small);
    }
    .choices {
      display: flex;
      justify-content: flex-end;
    }
    .action {
      min-height: 44px;
      min-width: 44px;
      padding: 0 16px;
      border: 0;
      border-radius: var(--radius);
      background: var(--a-accent);
      color: var(--a-on-accent);
      font: inherit;
      font-weight: 600;
      cursor: pointer;
    }
  `,
})
export class AppIdentityCard {
  protected readonly notice = inject(AppIdentityNotice);
}
