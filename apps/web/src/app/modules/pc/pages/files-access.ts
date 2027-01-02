import { formatDate } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DOCUMENT,
  ElementRef,
  Injector,
  LOCALE_ID,
  afterNextRender,
  computed,
  effect,
  inject,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { PcFilesAccess, filesNotTurnedOff } from '../data/pc-files-access';
import { troubleOf } from '../data/pc-files-trouble';
import { tick } from '../input/haptics';
import { PcConfirmSheet } from '../ui/confirm-sheet';

/** Whether the files of this PC are on for the phone, and the way to turn them off. */
@Component({
  selector: 'app-pc-files-access',
  imports: [PcConfirmSheet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  // What the focus falls back on: the button leaves when the files are off.
  host: { tabindex: '-1' },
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
    @if (notDone(); as text) {
      <p class="ui-notice bad" role="alert">{{ text }}</p>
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
        (closed)="left()"
      />
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
    }
    /* With nothing to say it takes no gap of the page. */
    :host(:empty) {
      display: none;
    }
    p {
      margin: 0;
    }
    .ui-btn {
      flex: none;
    }
  `,
})
export class PcFilesAccessRow {
  /** The question left the focus nowhere and there is nothing here to take it: the page places it. */
  readonly focusLeft = output<void>();
  protected readonly access = inject(PcFilesAccess);
  private readonly locale = inject(LOCALE_ID);
  private readonly doc = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly sheet = viewChild<PcConfirmSheet>('sheet');

  /** The PC that the question on the screen is about. */
  protected readonly asking = signal<{ readonly pc: string | null } | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  /** Said in the page when the question is no longer there to say it. */
  protected readonly notDone = signal<string | null>(null);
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

  /** The question already on its way out: what happens from then on is not about it. */
  private leaving: unknown = null;

  constructor() {
    // The question is about one PC with the files on: without any of the two it leaves, with nothing sent.
    effect(() => {
      const asked = this.asking();
      if (asked === null || asked === this.leaving) return;
      const moved = this.access.pc() !== asked.pc;
      const on = this.access.state()?.on;
      const busy = this.busy();
      if (!moved && (busy || on === true)) return;
      if (!busy && (moved || on === undefined)) this.notDone.set(filesNotTurnedOff());
      this.close(asked);
    });
  }

  private close(asked: unknown): void {
    if (this.asking() !== asked || this.leaving === asked) return;
    this.leaving = asked;
    const sheet = this.sheet();
    if (sheet) sheet.close();
    else this.asking.set(null);
  }

  protected ask(): void {
    tick();
    this.error.set(null);
    this.notDone.set(null);
    this.asking.set({ pc: this.access.pc() });
  }

  protected left(): void {
    this.asking.set(null);
    afterNextRender(
      () => {
        const { activeElement, body } = this.doc;
        if (activeElement !== null && activeElement !== body) return;
        // With nothing to say it is hidden, and what is hidden takes no focus.
        if (this.host.matches(':empty')) this.focusLeft.emit();
        else this.host.focus();
      },
      { injector: this.injector },
    );
  }

  protected async turnOff(): Promise<void> {
    const asked = this.asking();
    if (asked === null || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.access.turnOff(asked.pc);
      this.close(asked);
    } catch (error) {
      const { text } = troubleOf(error);
      if (this.asking() === asked && this.leaving !== asked) this.error.set(text);
      else this.notDone.set(text);
    } finally {
      this.busy.set(false);
    }
  }
}
