import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { TvIcon } from '../../shared/ui/tv-icon';
import { ClimateEnergySheet } from './climate-energy-sheet';
import { ClimateEnergyStore } from './climate-energy-store';
import { energyText } from './climate-energy-text';
import type { ClimateUnit } from './climate-types';

/**
 * The energy of the month in the sheet "Mais", which opens the days and the cost. It is only there for a unit that counts
 * its energy, or while the token of the person does not let the maker tell it.
 */
@Component({
  selector: 'app-climate-energy-row',
  imports: [ClimateEnergySheet, TvIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (energy(); as energy) {
      <div class="ui-group ui-rise">
        <button
          type="button"
          class="ui-row"
          [attr.aria-haspopup]="'dialog'"
          (click)="opened.set(true)"
        >
          <span class="ui-row-text">
            <span class="ui-row-title" i18n="@@climate.energy.title">Consumo </span>
            <span class="ui-row-sub">{{ hint() }} </span>
          </span>
          @if (month(); as month) {
            <span class="value">{{ month }}</span>
          }
          <app-tv-icon class="go" name="right" />
        </button>
      </div>
      @if (opened()) {
        <app-climate-energy-sheet
          [name]="unit().name"
          [energy]="energy"
          [own]="own()"
          (renewed)="renewed.emit()"
          (closed)="opened.set(false)"
        />
      }
    }
  `,
  styleUrl: '../../shared/ui/control-rows.css',
  styles: `
    :host:empty {
      display: none;
    }
  `,
})
export class ClimateEnergyRow {
  readonly unit = input.required<ClimateUnit>();
  /** The person wants to give another token. */
  readonly renewed = output<void>();

  private readonly store = inject(ClimateEnergyStore);
  protected readonly opened = signal(false);
  protected readonly own = computed(() => !this.unit().sharedBy);
  private readonly denied = computed(() => this.own() && this.store.denied());
  protected readonly energy = computed(() => {
    const energy = this.store.of(this.unit().id);
    const counts = energy?.supported ?? this.denied();
    return counts ? energy : undefined;
  });
  protected readonly month = computed(() => {
    const wh = this.energy()?.monthWh ?? null;
    return wh === null ? null : energyText(Number(wh));
  });
  protected readonly hint = computed(() => {
    if (this.month()) return $localize`:@@climate.energy.month:Este mês`;
    return this.denied()
      ? $localize`:@@climate.energy.denied.short:Falta a permissão`
      : $localize`:@@climate.energy.none:Nenhum dia contado neste mês`;
  });

  constructor() {
    void this.store.read();
  }
}
