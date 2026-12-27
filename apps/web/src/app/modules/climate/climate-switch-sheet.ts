import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';
import {
  closeDialog,
  leaveDialog,
  onDialogBackdropClick,
  restoreDialogFocus,
} from '../../shared/ui/dialog-motion';
import { clockTime } from '../../shared/ui/power-schedule';
import { StatusDot } from '../../shared/ui/status-dot';
import { TvIcon } from '../../shared/ui/tv-icon';
import { ClimateIcon } from './climate-icon';
import { degrees, phaseOf, stateLabel } from './climate-labels';
import { offAt, type ClimateUnit } from './climate-types';

/** The sheet with the units, opened by the name in the header: a touch on a row takes that unit to the page. */
@Component({
  selector: 'app-climate-switch-sheet',
  imports: [ClimateIcon, StatusDot, TvIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <dialog
      #dialog
      class="ui-dialog"
      aria-labelledby="climate-switch-title"
      (cancel)="$event.preventDefault(); close()"
    >
      <span class="handle" aria-hidden="true"></span>
      <div class="top">
        <h2 id="climate-switch-title" i18n="@@climate.switch.title">Escolher o ar</h2>
        <button
          type="button"
          class="x"
          aria-label="Fechar"
          i18n-aria-label="@@climate.switch.close"
          (click)="close()"
        >
          <app-tv-icon name="close" />
        </button>
      </div>
      <ul class="ui-group ui-stagger">
        @for (row of rows(); track row.unit.id) {
          <li class="ui-rise">
            <button
              type="button"
              class="ui-row"
              [attr.aria-current]="row.unit.id === current() ? 'true' : null"
              (click)="pick(row.unit.id)"
            >
              <span class="ui-tile"><app-climate-icon [mode]="row.mode" /></span>
              <span class="ui-row-text">
                <strong class="ui-row-title">{{ row.unit.name }} </strong>
                <span class="ui-row-sub">{{ row.state }} </span>
              </span>
              @if (row.degrees; as degrees) {
                <span class="degrees">{{ degrees }}°</span>
              }
              <app-status-dot class="dot" [phase]="row.phase" />
              <app-tv-icon class="check" [class.on]="row.unit.id === current()" name="check" />
            </button>
          </li>
        }
      </ul>
    </dialog>
  `,
  styleUrl: './climate-switch-sheet.css',
})
export class ClimateSwitchSheet {
  readonly units = input.required<readonly ClimateUnit[]>();
  /** The id of the unit on the page. */
  readonly current = input.required<string>();
  /** The time now, for the timers. */
  readonly now = input.required<number>();
  readonly picked = output<string>();
  readonly closed = output<void>();

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private opener: Element | null = null;
  private gone = false;
  protected readonly rows = computed(() =>
    this.units().map((unit) => {
      const { online, state } = unit;
      const off = online ? offAt(unit, this.now()) : null;
      const time = off && clockTime(off);
      return {
        unit,
        mode: online && state.power ? state.mode : null,
        state: [stateLabel(unit), time && $localize`:@@climate.card.off-at:desliga às ${time}:off:`]
          .filter(Boolean)
          .join(' · '),
        degrees: online && state.target !== null ? degrees(state.target) : null,
        phase: phaseOf(unit),
      };
    }),
  );

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.gone = true));
    afterNextRender(() => {
      const dialog = this.dialog().nativeElement;
      this.opener = document.activeElement;
      dialog.showModal();
      onDialogBackdropClick(dialog, () => this.close());
    });
  }

  protected pick(id: string): void {
    this.picked.emit(id);
    this.close();
  }

  protected close(): void {
    const dialog = this.dialog().nativeElement;
    leaveDialog(dialog, () => {
      if (this.gone) return;
      closeDialog(dialog);
      restoreDialogFocus(this.opener);
      this.closed.emit();
    });
  }
}
