import { Component, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ConnectivityService } from '../../core/connectivity/connectivity.service';
import { PcShareApi } from './pc-share-api';
import { PcShareHistory } from './pc-share-history';

/**
 * "Compartilhar" de um computador da própria conta, que abre "Convidar" da Família com ele escolhido, e o histórico de quem o
 * usou. Só aparecem para quem pode dar o computador: a API recusa as outras contas.
 */
@Component({
  selector: 'app-pc-share',
  imports: [PcShareHistory, RouterLink],
  template: `
    @if (offered()) {
      <a
        class="share secondary ui-btn"
        routerLink="/familia/convidar"
        [queryParams]="{ modulo: 'module:pc', coisa: pcId() }"
        [attr.aria-label]="shareLabel()"
        i18n="@@devices.share"
        >Compartilhar</a
      >
      <button
        type="button"
        class="secondary ui-btn"
        [disabled]="!online()"
        [attr.aria-haspopup]="'dialog'"
        [attr.aria-label]="historyLabel()"
        (click)="open.set(true)"
        i18n="@@devices.share.history-open"
      >
        Ver Histórico
      </button>
    }
    @if (open()) {
      <app-pc-share-history [pcId]="pcId()" [name]="name()" (closed)="open.set(false)" />
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-2);
    }
    .ui-btn {
      flex: 1 1 auto;
    }
  `,
})
export class PcShare {
  private readonly api = inject(PcShareApi);

  readonly pcId = input.required<string>();
  readonly name = input.required<string>();

  protected readonly online = inject(ConnectivityService).online;
  protected readonly offered = signal(false);
  protected readonly open = signal(false);

  constructor() {
    effect(() => {
      const pcId = this.pcId();
      untracked(() => void this.ask(pcId));
    });
  }

  protected shareLabel(): string {
    return $localize`:@@devices.share-label:Compartilhar ${this.name()}:name:`;
  }

  protected historyLabel(): string {
    return $localize`:@@devices.share.history-label:Ver Histórico de ${this.name()}:name:`;
  }

  private async ask(pcId: string): Promise<void> {
    const offered = await this.api.offered(pcId);
    if (pcId === this.pcId()) this.offered.set(offered);
  }
}
