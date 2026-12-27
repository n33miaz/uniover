import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
} from '@angular/core';
import { Router } from '@angular/router';
import { ClimateAvailability } from '../../core/modules/climate-availability';
import { ClockService } from '../../core/time/clock.service';
import { LoadingFrame } from '../../shared/ui/skeleton/loading-frame';
import { Skeleton } from '../../shared/ui/skeleton/skeleton';
import { TvIcon } from '../../shared/ui/tv-icon';
import { ClimateCards } from './climate-cards';
import { ClimateConnect } from './climate-connect';
import { ClimateDial } from './climate-dial';
import { ClimateIcon } from './climate-icon';
import { MODES, WINDS } from './climate-labels';
import { ClimateOffSheet } from './climate-off-sheet';
import { ClimateStore } from './climate-store';
import { fitTarget, limitsOf, nudgedTarget, offAt, type ClimateUnit } from './climate-types';

const isOn = ({ online, state }: ClimateUnit) => online && state.power;

const toneOf = (unit: ClimateUnit) =>
  isOn(unit) && unit.state.mode ? `var(--climate-${unit.state.mode})` : 'var(--a-ink3)';

/** How full the arc of a unit is; empty without degrees to show. */
function fractionOf(unit: ClimateUnit): number {
  const { state } = unit;
  const limits = limitsOf(unit);
  if (state.target === null || (state.power && state.mode === 'fan')) return 0;
  if (!limits || limits.max <= limits.min) return 0;
  return Math.min(1, Math.max(0, (state.target - limits.min) / (limits.max - limits.min)));
}

/**
 * "Ar": the units of the home on a row of cards and, below it, the dial, the modes and the wind of the one in the middle.
 * The state is read when the screen opens and when it comes back to the front, and every command answers with it.
 */
@Component({
  selector: 'app-climate-page',
  imports: [
    ClimateCards,
    ClimateConnect,
    ClimateDial,
    ClimateIcon,
    ClimateOffSheet,
    LoadingFrame,
    Skeleton,
    TvIcon,
  ],
  providers: [ClimateStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './climate.page.html',
  styleUrl: './climate.page.css',
})
export class ClimatePage {
  protected readonly store = inject(ClimateStore);
  private readonly clock = inject(ClockService);
  protected readonly loading = $localize`:@@climate.loading:Carregando o ar…`;

  protected readonly now = computed(() => {
    // A state that has just arrived is newer than the last tick of the clock.
    this.store.units();
    return Math.max(this.clock.now().getTime(), Date.now());
  });
  /** Where the row of cards is: between two units while it slides. */
  protected readonly position = signal(0);
  protected readonly unit = computed<ClimateUnit | undefined>(
    () => this.store.units()[Math.round(this.inside())],
  );
  /** "Usar Outro Token" was touched; a new reading closes it. */
  protected readonly otherToken = linkedSignal({
    source: () => this.store.units(),
    computation: () => false,
  });
  protected readonly connecting = computed(
    () => this.otherToken() || ['none', 'refused'].includes(this.store.connection() ?? ''),
  );
  /** The unit of the open sheet, by its id. */
  protected readonly offSheet = signal<string | null>(null);
  protected readonly turningOff = computed(() =>
    this.store.units().find(({ id }) => id === this.offSheet()),
  );

  /** The present mode has degrees to change. */
  protected readonly hasDegrees = computed(() => {
    const unit = this.unit();
    return !!unit && limitsOf(unit) !== null && !(isOn(unit) && unit.state.mode === 'fan');
  });
  protected readonly modes = computed(() =>
    MODES.filter(({ id }) => this.unit()?.can.modes.includes(id)),
  );
  protected readonly winds = computed(() =>
    WINDS.filter(({ id }) => this.unit()?.can.fan.includes(id)),
  );
  protected readonly powerLabel = computed(() => {
    const unit = this.unit();
    return unit?.state.power
      ? $localize`:@@climate.power.off:Desligar ${unit.name}:name:`
      : $localize`:@@climate.power.on:Ligar ${unit?.name}:name:`;
  });

  /** The two units around the position and how far it is from the first to the second. */
  private readonly between = computed(() => {
    const units = this.store.units();
    const from = Math.floor(this.inside());
    return { a: units[from], b: units[from + 1] ?? units[from], part: this.inside() - from };
  });
  protected readonly blend = computed(() => {
    const { a, b, part } = this.between();
    const mix = (from: number, to: number) => from + (to - from) * part;
    const [from, to] = [a.state.target, b.state.target];
    const near = part < 0.5 ? a : b;
    const limits = limitsOf(near);
    // Without limits there is no scale to blend on: the number is the one of the unit, or the air of its room.
    const own = near.state.target ?? (limits ? null : near.state.current);
    return {
      value: !limits || from === null || to === null ? own : fitTarget(mix(from, to), limits),
      fraction: mix(fractionOf(a), fractionOf(b)),
    };
  });
  protected readonly tone = computed(() => {
    const { a, b, part } = this.between();
    if (!a) return null;
    const [from, to] = [toneOf(a), toneOf(b)];
    return part === 0 || from === to
      ? from
      : `color-mix(in srgb, ${to} ${Math.round(part * 100)}%, ${from})`;
  });

  protected readonly timeLeft = computed(() => {
    const unit = this.unit();
    const at = unit && offAt(unit, this.now());
    if (!at) return null;
    const total = Math.max(1, Math.round((at.getTime() - this.now()) / 60_000));
    const [hours, minutes] = [Math.floor(total / 60), total % 60];
    if (hours === 0) return $localize`:@@climate.left.minutes:Desliga em ${minutes}:minutes: min`;
    return minutes === 0
      ? $localize`:@@climate.left.hours:Desliga em ${hours}:hours: h`
      : $localize`:@@climate.left.both:Desliga em ${hours}:hours: h ${minutes}:minutes: min`;
  });

  protected readonly progress = computed(() => {
    const note = this.store.note();
    if (!note || note.unit !== this.unit()?.id) return '';
    if (note.kind === 'sending') return $localize`:@@climate.note.sending:Enviando`;
    return note.kind === 'confirmed' ? $localize`:@@climate.note.confirmed:Confirmado pelo ar` : '';
  });
  protected readonly failure = computed(() => {
    const note = this.store.note();
    return note?.kind === 'failed' ? note.text : null;
  });

  constructor() {
    const doc = inject(DOCUMENT);
    const router = inject(Router);
    const availability = inject(ClimateAvailability);
    const seen = () => {
      if (doc.visibilityState === 'visible') void this.store.refresh();
      else this.store.flush();
    };
    doc.addEventListener('visibilitychange', seen);
    inject(DestroyRef).onDestroy(() => {
      doc.removeEventListener('visibilitychange', seen);
      this.store.flush();
    });
    effect(() => {
      if (this.store.gone()) {
        availability.tell(false);
        void router.navigateByUrl('/', { replaceUrl: true });
      } else if (this.store.connection() !== null) availability.tell(true);
    });
    void this.store.refresh();
  }

  /** Reads the unit again: a second quick touch may come before the screen is drawn. */
  protected nudge(direction: 1 | -1): void {
    const unit = this.unit();
    const limits = unit && limitsOf(unit);
    if (!limits) return;
    const next = nudgedTarget(unit, limits, direction);
    if (next !== unit.state.target) this.store.setTarget(unit.id, next);
  }

  protected power(unit: ClimateUnit): void {
    if (unit.state.power) this.offSheet.set(unit.id);
    else void this.store.change(unit.id, { power: true });
  }

  /** The position kept inside the row, which may have lost a unit since. */
  private inside(): number {
    return Math.min(Math.max(0, this.position()), Math.max(0, this.store.units().length - 1));
  }
}
