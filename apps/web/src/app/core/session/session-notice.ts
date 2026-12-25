import { Component, computed, inject } from '@angular/core';
import { UsageTime, usageWarningText } from '../usage/usage-time';
import { SessionNoticeState } from './session-notice-state';

/**
 * Aviso "sessão a confirmar": aparece enquanto o app não conseguiu confirmar a sessão (sem rede, servidor
 * dormindo). A casca segue disponível e nada local é apagado. Fica na raiz do app; a tela de Ajustes mostra
 * o mesmo estado. A faixa abre e fecha empurrando a tela (ver `ui-collapse` em styles.css), sem salto.
 *
 * Na TV e no PC a mesma faixa diz, com discrição, a hora em que o tempo de uso da pessoa acaba (`UsageTime`).
 *
 * As esperas antes de aparecer são de `SessionNoticeState`. Com uma página aberta que desenha a sua própria linha de aviso
 * a faixa não aparece: é a página que diz o mesmo.
 */
@Component({
  selector: 'app-session-notice',
  template: `
    <div role="status">
      @if (text(); as text) {
        <div class="ui-collapse" [animate.leave]="'leaving'">
          <div class="ui-collapse-inner">
            <p class="notice">{{ text }}</p>
          </div>
        </div>
      }
    </div>
  `,
  styles: `
    .notice {
      margin: 0;
      padding: 10px var(--gutter);
      font-size: 0.9rem;
      border-bottom: 1px solid var(--a-line);
      border-left: 4px solid var(--a-warn);
      background: var(--a-elev);
      color: var(--a-ink);
    }
  `,
})
export class SessionNotice {
  private readonly state = inject(SessionNoticeState);
  private readonly usage = inject(UsageTime);
  protected readonly text = computed(() => {
    if (this.state.due() && !this.state.hosted())
      return $localize`:@@session.no-answer:Sem resposta do servidor. O app tenta de novo sozinho.`;
    const warning = this.usage.warning();
    return warning && usageWarningText(warning);
  });
}
