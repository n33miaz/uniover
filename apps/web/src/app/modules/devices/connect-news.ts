import { Component, input, output } from '@angular/core';
import type { DeviceAgent } from './devices-api';

/**
 * O que a vigia dos computadores tem a dizer: um computador novo que não foi aprovado nesta página, com o nome dele e o
 * botão de confirmar (a API não diz de quem ele é), ou que a página parou de procurar. Fica sempre na página, também
 * vazia: a região precisa existir antes do texto para o leitor de tela anunciar.
 */
@Component({
  selector: 'app-connect-news',
  template: `
    <div role="status" [attr.aria-atomic]="false">
      @for (pc of pcs(); track pc.id) {
        <div class="news ui-notice">
          <p [id]="'connect-news-' + pc.id" i18n="@@devices.connect-news.new-pc">
            <strong>{{ pc.name }}</strong> acabou de ser aprovado. É o computador que você está
            conectando?
          </p>
          <button
            type="button"
            class="ui-btn block"
            [attr.aria-describedby]="'connect-news-' + pc.id"
            (click)="chosen.emit(pc)"
            i18n="@@devices.connect-news.use"
          >
            É Este Computador
          </button>
        </div>
      }
      @if (stopped()) {
        <div class="news ui-notice">
          <p i18n="@@devices.connect-news.stopped">
            A página parou de procurar o computador. Se a janela do UniOver ainda está aberta,
            procure de novo.
          </p>
          <button
            type="button"
            class="ui-btn block"
            (click)="retry.emit()"
            i18n="@@devices.connect-news.retry"
          >
            Procurar de Novo
          </button>
        </div>
      }
    </div>
  `,
  styles: `
    .news {
      flex-direction: column;
      margin-top: var(--space-4);
    }
    p {
      margin: 0;
      font-weight: 400;
      line-height: 1.45;
      overflow-wrap: anywhere;
      text-wrap: pretty;
    }
  `,
})
export class ConnectNews {
  readonly pcs = input.required<readonly DeviceAgent[]>();
  readonly stopped = input(false);
  readonly chosen = output<DeviceAgent>();
  readonly retry = output<void>();
}
