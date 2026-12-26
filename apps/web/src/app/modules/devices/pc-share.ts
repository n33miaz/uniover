import { Component, effect, inject, input, signal, untracked } from '@angular/core';
import { ConnectivityService } from '../../core/connectivity/connectivity.service';
import { PcShareApi } from './pc-share-api';
import { PcShareSheet } from './pc-share-sheet';

/** "Compartilhar" de um computador da própria conta. Só aparece quando a API sabe compartilhar. */
@Component({
  selector: 'app-pc-share',
  imports: [PcShareSheet],
  template: `
    @if (offered()) {
      <button
        type="button"
        class="share secondary ui-btn"
        [disabled]="!online()"
        [attr.aria-haspopup]="'dialog'"
        [attr.aria-label]="label()"
        (click)="open.set(true)"
        i18n="@@devices.share"
      >
        Compartilhar
      </button>
    }
    @if (open()) {
      <app-pc-share-sheet [pcId]="pcId()" [name]="name()" (closed)="open.set(false)" />
    }
  `,
  styles: `
    button {
      width: 100%;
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

  protected label(): string {
    return $localize`:@@devices.share-label:Compartilhar ${this.name()}:name:`;
  }

  private async ask(pcId: string): Promise<void> {
    const offered = await this.api.offered(pcId);
    if (pcId === this.pcId()) this.offered.set(offered);
  }
}
