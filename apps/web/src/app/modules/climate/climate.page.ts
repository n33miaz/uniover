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
import { Router, RouterLink } from '@angular/router';
import { ClimateAvailability } from '../../core/modules/climate-availability';
import { ClockService } from '../../core/time/clock.service';
import { PressFx, TV_PRESS_STILL } from '../../shared/ui/press-fx';
import { ReceivedFrom } from '../../shared/ui/received-from';
import { LoadingFrame } from '../../shared/ui/skeleton/loading-frame';
import { Skeleton } from '../../shared/ui/skeleton/skeleton';
import { StatusDot } from '../../shared/ui/status-dot';
import { ScheduleClock } from '../../shared/ui/schedule-clock';
import { TvIcon } from '../../shared/ui/tv-icon';
import { ClimateConnect } from './climate-connect';
import { ClimateControls } from './climate-controls';
import { ClimateDial } from './climate-dial';
import { ClimateEnergyRow } from './climate-energy-row';
import { ClimateEnergyStore } from './climate-energy-store';
import { ClimateHoldKey } from './climate-hold-key';
import { ClimateIcon } from './climate-icon';
import {
  MODES,
  WINDS,
  duration,
  minutesLeft,
  optionsOf,
  phaseOf,
  roomText,
  stateLabel,
} from './climate-labels';
import { ClimateOffSheet } from './climate-off-sheet';
import { ClimateOptionsSheet } from './climate-options-sheet';
import { ClimateQuick } from './climate-quick';
import { ClimateSheet } from './climate-sheet';
import { ClimateSlide } from './climate-slide';
import { ClimateStore } from './climate-store';
import { ClimateSwitchSheet } from './climate-switch-sheet';
import { ClimateUnitsRow } from './climate-units-row';
import {
  controlOf,
  controlsInMore,
  controlsInSight,
  fitsOneLine,
  isOn,
  limitsOf,
  nudgedTarget,
  offAt,
  quickControls,
  type ClimateOption,
  type ClimateUnit,
} from './climate-types';

/** Up to how many letters a name fits in one line of the header, whole and a little smaller; the same as in the TV. */
const SHORT_NAME = 6;
const MEDIUM_NAME = 12;

/** How long the page says why a blocked function does not work. */
const TOLD_MS = 4000;

/** The degrees are at rest when nobody changes them for this long: the time of the glide of the ring. */
const REST_MS = 350;

/** What the page says in the place of the control. */
interface Blank {
  readonly title: string;
  readonly text: string;
  readonly alert?: boolean;
}

/**
 * "Ar": one unit of the home at a time, in the shape of the TV and PC remotes. The name in the header changes the unit; the
 * ring, the pill, the modes and the wind are its control. The state is read when the screen opens and when it comes back to
 * the front, and every command answers with it.
 */
@Component({
  selector: 'app-climate-page',
  imports: [
    ClimateConnect,
    ClimateControls,
    ClimateDial,
    ClimateEnergyRow,
    ClimateHoldKey,
    ClimateIcon,
    ClimateOffSheet,
    ClimateOptionsSheet,
    ClimateQuick,
    ClimateSheet,
    ClimateSlide,
    ClimateSwitchSheet,
    ClimateUnitsRow,
    LoadingFrame,
    PressFx,
    ReceivedFrom,
    RouterLink,
    Skeleton,
    StatusDot,
    ScheduleClock,
    TvIcon,
  ],
  providers: [
    ClimateStore,
    ClimateEnergyStore,
    // The number and the arc are what moves with a touch on plus or minus: the keys only light.
    { provide: TV_PRESS_STILL, useValue: new Set(['more', 'clock', 'plus', 'minus']) },
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './climate.page.html',
  styleUrls: [
    '../../shared/ui/remote-header.css',
    './climate.page.css',
    './climate-keys.css',
    './climate-says.css',
    './climate-off.css',
  ],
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
  /** The id of the unit picked in the row or in the sheet; until then, and when it is gone, the first one is on the page. */
  protected readonly chosen = signal<string | null>(null);
  protected readonly unit = computed<ClimateUnit | undefined>(() => {
    const units = this.store.units();
    return units.find(({ id }) => id === this.chosen()) ?? units[0];
  });
  protected readonly several = computed(() => !this.connecting() && this.store.units().length > 1);
  protected readonly switching = signal(false);
  protected readonly phaseOf = phaseOf;
  protected readonly stateLabel = stateLabel;
  /**
   * The steps to connect stay although the account is connected: "Usar Outro Token" was touched, or the last step waits for
   * "Abrir o Controle". A new reading does not close them: the person goes to the site of the maker and comes back.
   */
  protected readonly connectHeld = signal(false);
  protected readonly connecting = computed(
    () => this.connectHeld() || ['none', 'refused'].includes(this.store.connection() ?? ''),
  );
  /** The unit the header speaks of: none while the account is not connected. */
  protected readonly shown = computed(() => (this.connecting() ? undefined : this.unit()));
  protected readonly name = computed(
    () => this.shown()?.name ?? $localize`:@@module.climate.title:Ar`,
  );
  protected readonly nameSize = computed(() => {
    const letters = this.name().length;
    if (letters <= SHORT_NAME) return 'short';
    return letters <= MEDIUM_NAME ? 'medium' : 'long';
  });
  protected readonly switchLabel = computed(
    () => $localize`:@@climate.header.switch:${this.name()}:name:, trocar de ar`,
  );
  /** The unit of the sheet that turns it off, by its id. */
  protected readonly offSheet = signal<string | null>(null);
  protected readonly turningOff = computed(() =>
    this.store.units().find(({ id }) => id === this.offSheet()),
  );

  /** The two halves of the pill, from the top. */
  protected readonly steps = [
    { icon: 'plus', by: 1, label: $localize`:@@climate.more:Mais um grau` },
    { icon: 'minus', by: -1, label: $localize`:@@climate.less:Menos um grau` },
  ] as const;
  /** The present mode has degrees to change. */
  protected readonly hasDegrees = computed(() => {
    const unit = this.unit();
    return !!unit && limitsOf(unit) !== null && !(isOn(unit) && unit.state.mode === 'fan');
  });
  protected readonly modes = computed(() =>
    MODES.filter(({ id }) => this.unit()?.can.modes.includes(id)),
  );
  protected readonly windLabel = $localize`:@@climate.winds:Vento`;
  private readonly fan = computed(() => controlOf(this.unit(), 'fan'));
  /** Every wind the unit tells in its controls; without them, the four of the fixed fields. */
  protected readonly winds = computed<readonly ClimateOption[]>(() => {
    const fan = this.fan();
    return fan ? optionsOf(fan) : WINDS.filter(({ id }) => this.unit()?.can.fan.includes(id));
  });
  protected readonly wind = computed(() => this.fan()?.value ?? this.unit()?.state.fan);
  protected readonly windName = computed(
    () => this.winds().find(({ id }) => id === this.wind())?.label,
  );
  protected readonly windsFit = computed(() => fitsOneLine(this.winds()));
  protected readonly windOff = computed(() => !this.unit()?.state.power || !!this.fan()?.blocked);
  protected readonly windSheet = signal(false);
  /** Where the present wind is between the weakest and the strongest of the unit, from 0 to 1; in the middle for "Auto". */
  protected readonly strength = computed(() => {
    const winds = this.winds().filter(({ id }) => id !== 'auto');
    const at = winds.findIndex(({ id }) => id === this.wind());
    return at < 0 || winds.length < 2 ? 0.5 : at / (winds.length - 1);
  });
  /** The degrees are changing, with a finger on the ring or with the keys. */
  protected readonly changing = signal(false);
  private rest?: ReturnType<typeof setTimeout>;
  /** The useful functions of the unit have a key each. */
  protected readonly hasQuick = computed(() => {
    const unit = this.reached();
    return !!unit && quickControls(unit).length > 0;
  });
  /** Why the blocked function that was just touched does not work; it leaves by itself, or with another unit. */
  protected readonly told = linkedSignal<unknown, string | null>({
    source: () => [this.unit()?.id, this.unit()?.state.power, this.store.note()],
    computation: () => null,
  });
  protected readonly room = computed(() => {
    const unit = this.unit();
    return unit?.online ? roomText(unit, this.now()) : '';
  });
  /** The control whose sheet is open, in the page or in "Mais"; another unit closes it. */
  protected readonly opened = linkedSignal<unknown, string | null>({
    source: () => this.unit()?.id,
    computation: () => null,
  });
  private readonly hidden = signal(false);
  /** Nobody sees the ring, or a sheet is over it. */
  protected readonly covered = computed(
    () =>
      this.hidden() ||
      this.switching() ||
      this.moreOpen() ||
      this.windSheet() ||
      this.offSheet() !== null ||
      this.opened() !== null,
  );
  /** What the unit has besides the keys of the page: what stays in sight below them, and what goes to the sheet "Mais". */
  private readonly reached = computed(() => {
    const unit = this.shown();
    return unit?.online ? unit : null;
  });
  protected readonly inSight = computed(() => {
    const unit = this.reached();
    return unit ? controlsInSight(unit) : [];
  });
  protected readonly more = computed(() => {
    const unit = this.reached();
    return unit ? controlsInMore(unit) : [];
  });
  /** Only one's own unit is given to others; a received one is not passed on. */
  protected readonly canShare = computed(() => {
    const unit = this.shown();
    return !!unit && !unit.sharedBy;
  });
  protected readonly hasMore = computed(() => this.more().length > 0 || this.canShare());
  protected readonly owner = computed(() => this.store.holders()[this.unit()?.sharedBy ?? '']);
  protected readonly moreTitle = $localize`:@@climate.more.title:Mais`;
  protected readonly moreOpen = signal(false);
  protected readonly powerLabel = computed(() => {
    const unit = this.unit();
    return unit?.state.power
      ? $localize`:@@climate.power.off:Desligar ${unit.name}:name:`
      : $localize`:@@climate.power.on:Ligar ${unit?.name}:name:`;
  });

  protected readonly timeLeft = computed(() => {
    const unit = this.unit();
    const at = unit && offAt(unit, this.now());
    if (!at) return null;
    const left = duration(minutesLeft(at, this.now()));
    return $localize`:@@climate.left:Desliga em ${left}:left:`;
  });

  protected readonly progress = computed(() => {
    const note = this.store.note();
    if (!note || note.unit !== this.unit()?.id) return '';
    if (note.kind === 'sending') return $localize`:@@climate.note.sending:Enviando`;
    return note.kind === 'confirmed' ? $localize`:@@climate.note.confirmed:Confirmado pelo ar` : '';
  });
  /** What the line under the readings says now: each text fades in, and the last one fades out. */
  protected readonly said = computed(() => this.told() ?? this.progress());
  protected readonly failure = computed(() => {
    const note = this.store.note();
    return note?.kind === 'failed' ? note.text : null;
  });
  private readonly busy = $localize`:@@climate.busy:A marca recebeu pedidos demais. Espere alguns minutos e tente de novo.`;
  protected readonly notice = computed(() => {
    const failure = this.failure();
    if (failure) return { text: failure, warn: false };
    return this.store.connection() === 'busy' ? { text: this.busy, warn: true } : null;
  });
  protected readonly waiting = computed(() => this.store.connection() === null && !this.failure());
  /** Why there is no control to show, or `null` with one. */
  protected readonly blank = computed<Blank | null>(() => {
    const unit = this.unit();
    if (unit?.online) return null;
    if (unit)
      return {
        title: $localize`:@@climate.offline.title:Ar sem Conexão`,
        text: $localize`:@@climate.offline:Veja se ele está na tomada e se o Wi-Fi da casa funciona.`,
      };
    const failure = this.failure();
    if (failure)
      return {
        title: $localize`:@@climate.unread.title:Ar Indisponível`,
        text: failure,
        alert: true,
      };
    if (this.store.connection() === 'busy')
      return {
        title: $localize`:@@climate.busy.title:Pedidos Demais`,
        text: this.busy,
        alert: true,
      };
    return {
      title: $localize`:@@climate.none.title:Nenhum Ar Encontrado`,
      text: $localize`:@@climate.none:Só aparece o ar que tem Wi-Fi e já está no aplicativo da marca.`,
    };
  });

  constructor() {
    const doc = inject(DOCUMENT);
    const router = inject(Router);
    const availability = inject(ClimateAvailability);
    const seen = () => {
      this.hidden.set(doc.visibilityState !== 'visible');
      if (doc.visibilityState === 'visible') void this.store.refresh();
      else this.store.flush();
    };
    doc.addEventListener('visibilitychange', seen);
    inject(DestroyRef).onDestroy(() => {
      doc.removeEventListener('visibilitychange', seen);
      clearTimeout(this.rest);
      this.store.flush();
    });
    effect((onCleanup) => {
      if (!this.told()) return;
      const leave = setTimeout(() => this.told.set(null), TOLD_MS);
      onCleanup(() => clearTimeout(leave));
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
    if (next !== unit.state.target) this.aim(unit.id, next);
  }

  /** New degrees: under a finger that still turns they are only shown, and otherwise they are sent. */
  protected aim(id: string, target: number, turning = false): void {
    this.changing.set(true);
    clearTimeout(this.rest);
    this.rest = setTimeout(() => this.changing.set(false), REST_MS);
    if (turning) this.store.preview(id, target);
    else this.store.setTarget(id, target);
  }

  protected power(unit: ClimateUnit): void {
    if (unit.state.power) this.offSheet.set(unit.id);
    else void this.store.change(unit.id, { power: true });
  }
}
