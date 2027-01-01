import { formatDate } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  LOCALE_ID,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { PcFilesAccess } from '../data/pc-files-access';
import { troubleOf } from '../data/pc-files-trouble';
import { tick } from '../input/haptics';
import { PcConfirmSheet } from '../ui/confirm-sheet';

/** Whether the files of this PC are on for the phone, and the way to turn them off. */
@Component({
  selector: 'app-pc-files-access',
  imports: [PcConfirmSheet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (access.state(); as state) {
      <div class="ui-group">
        <div class="ui-row">
          <p class="ui-row-text" role="status">{{ text() }}</p>
          @if (state.on) {
            <button
              type="button"
              class="ui-btn"
              [attr.data-action]="'files-off'"
              [attr.aria-haspopup]="'dialog'"
              (click)="ask()"
              i18n="@@pc.files.access.off"
            >
              Desligar
            </button>
          }
        </div>
      </div>
    }
    @if (asking()) {
      <app-pc-confirm-sheet
        #sheet
        [heading]="heading"
        [text]="explanation"
        [confirmLabel]="confirmLabel"
        [danger]="true"
        [busy]="busy()"
        [error]="error()"
        (confirmed)="turnOff()"
        (closed)="asking.set(false)"
      />
    }
  `,
  styles: `
    p {
      margin: 0;
    }
    .ui-btn {
      flex: none;
    }
  `,
})
export class PcFilesAccessRow {
  protected readonly access = inject(PcFilesAccess);
  private readonly locale = inject(LOCALE_ID);
  private readonly sheet = viewChild<PcConfirmSheet>('sheet');

  protected readonly asking = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly heading = $localize`:@@pc.files.access.question:Desligar os arquivos pelo celular?`;
  protected readonly explanation = $localize`:@@pc.files.access.explanation:Nenhum celular usa mais os arquivos deste PC. Para ligar de novo, é preciso estar no PC.`;
  protected readonly confirmLabel = $localize`:@@pc.files.access.off:Desligar`;

  protected readonly text = computed(() => {
    const state = this.access.state();
    if (!state?.on) return $localize`:@@pc.files.access.is-off:Arquivos pelo celular: desligado`;
    if (state.since === null)
      return $localize`:@@pc.files.access.is-on:Arquivos pelo celular: ativo`;
    const date = formatDate(state.since, 'dd/MM/yyyy', this.locale);
    return $localize`:@@pc.files.access.since:Arquivos pelo celular: ativo desde ${date}:date:`;
  });

  protected ask(): void {
    tick();
    this.error.set(null);
    this.asking.set(true);
  }

  protected async turnOff(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.access.turnOff(this.access.pc());
      this.sheet()?.close();
    } catch (error) {
      this.error.set(troubleOf(error).text);
    } finally {
      this.busy.set(false);
    }
  }
}
