import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { PowerSchedule, type PendingPowerOff } from '../../shared/ui/power-schedule';
import { PowerRow, PowerWindow } from '../../shared/ui/power-window';
import { TvIcon } from '../../shared/ui/tv-icon';
import { unitNames } from './climate-labels';
import { ClimateStore } from './climate-store';
import { isOn, offAt, type ClimateUnit } from './climate-types';

/** The longest timer the API takes, in minutes. */
const LONGEST = 1440;

/** "Desligar o ar?": the power window of the TV, with turning off now, one or all, and the schedule. A failure stays inside it. */
@Component({
  selector: 'app-climate-off-sheet',
  imports: [PowerRow, PowerSchedule, PowerWindow, TvIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-power-window [label]="title" [error]="error()" [busy]="busy()" (closed)="closed.emit()">
      <app-power-row
        name="now"
        [fx]="'power'"
        [danger]="true"
        [heading]="offLabel"
        [disabled]="busy()"
        (chosen)="turnOff()"
      >
        <app-tv-icon name="power" />
      </app-power-row>
      @if (on().length > 1) {
        <app-power-row
          name="all"
          [fx]="'power'"
          [heading]="allLabel"
          [hint]="names()"
          [disabled]="busy()"
          (chosen)="turnAllOff()"
        >
          <app-tv-icon name="power" />
        </app-power-row>
      }
      @if (unit().can.offTimer) {
        <app-power-schedule
          [active]="active()"
          [busy]="busy()"
          [now]="now()"
          [(chosen)]="chosen"
          (chosenChange)="error.set(null)"
          (requested)="schedule($event)"
          (cancelled)="schedule(null)"
        />
      }
    </app-power-window>
  `,
})
export class ClimateOffSheet {
  readonly unit = input.required<ClimateUnit>();
  readonly now = input.required<number>();
  readonly closed = output<void>();

  private readonly store = inject(ClimateStore);
  private readonly window = viewChild.required(PowerWindow);
  protected readonly title = $localize`:@@climate.off.title:Desligar o ar?`;
  protected readonly offLabel = $localize`:@@climate.off.now:Desligar`;
  protected readonly allLabel = $localize`:@@climate.off.all:Desligar Tudo`;
  /** The units that are on now: with one there is nothing more to turn off. */
  protected readonly on = computed(() => this.store.units().filter(isOn));
  protected readonly names = computed(() => unitNames(this.on()));
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly chosen = signal<Date | null>(null);
  protected readonly active = computed<PendingPowerOff | null>(() => {
    const at = offAt(this.unit(), this.now());
    return at && { at: at.toISOString(), cancellable: true };
  });

  protected async turnOff(): Promise<void> {
    if (await this.ask(() => this.store.change(this.unit().id, { power: false })))
      this.window().leave();
  }

  protected async turnAllOff(): Promise<void> {
    if (await this.ask(() => this.store.turnAllOff())) this.window().leave();
  }

  protected async schedule(at: Date | null): Promise<void> {
    const left = at && Math.round((at.getTime() - Date.now()) / 60_000);
    const minutes = left === null ? null : Math.min(LONGEST, Math.max(1, left));
    if (await this.ask(() => this.store.schedule(this.unit().id, minutes))) this.chosen.set(null);
  }

  /** One request at a time; `true` when it went through. */
  private async ask(request: () => Promise<string | null>): Promise<boolean> {
    if (this.busy() || this.window().leaving) return false;
    this.busy.set(true);
    this.error.set(null);
    const failure = await request();
    this.busy.set(false);
    this.error.set(failure);
    return failure === null;
  }
}
