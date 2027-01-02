import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { CardSheet } from '../../shared/ui/card-sheet';
import { PressFx } from '../../shared/ui/press-fx';
import { ReceivedFrom } from '../../shared/ui/received-from';
import { LOADING_TIMING, LoadingFrame } from '../../shared/ui/skeleton/loading-frame';
import { Skeleton } from '../../shared/ui/skeleton/skeleton';
import { StatusDot } from '../../shared/ui/status-dot';
import type { TvPhase } from '../../shared/ui/status-phase';
import { TvIcon } from '../../shared/ui/tv-icon';
import { VacuumConnect } from './vacuum-connect';
import { SEARCH, blankOf, type VacuumBlank } from './vacuum-errors';
import { VacuumForget } from './vacuum-forget';
import { VacuumIcon } from './vacuum-icon';
import { VacuumPcSheet } from './vacuum-pc-sheet';
import { VacuumRing } from './vacuum-ring';
import { VacuumRows } from './vacuum-rows';
import { VacuumStore } from './vacuum-store';
import { VacuumSwitchSheet } from './vacuum-switch-sheet';
import {
  controlOf,
  controlsInMore,
  controlsInSight,
  errorOf,
  phaseOf,
  stateText,
  type VacuumUnit,
} from './vacuum-types';

/** Up to how many letters a name fits in one line of the header, whole and a little smaller; the same as in the TV. */
const SHORT_NAME = 6;
const MEDIUM_NAME = 12;

/** The app looks for a robot that does not answer at its address for 20 seconds before it gives up. */
const READING_MS = 45_000;

/**
 * "Aspirador": one robot at a time, in the shape of the TV and "Ar" remotes, commanded by the app of this phone with no server
 * between them, or by a PC of the account. The state is read when the page opens and when it comes back to the front, and every command answers with it.
 */
@Component({
  selector: 'app-vacuum-page',
  imports: [
    CardSheet,
    LoadingFrame,
    PressFx,
    ReceivedFrom,
    RouterLink,
    Skeleton,
    StatusDot,
    TvIcon,
    VacuumConnect,
    VacuumForget,
    VacuumIcon,
    VacuumPcSheet,
    VacuumRing,
    VacuumRows,
    VacuumSwitchSheet,
  ],
  providers: [{ provide: LOADING_TIMING, useValue: { giveUpAfterMs: READING_MS } }],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './vacuum.page.html',
  styleUrls: ['../../shared/ui/remote-header.css', './vacuum.page.css', './vacuum-keys.css'],
})
export class VacuumPage {
  protected readonly store = inject(VacuumStore);
  private readonly injector = inject(Injector);
  protected readonly loading = $localize`:@@vacuum.loading:Lendo o robô…`;
  protected readonly moreTitle = $localize`:@@vacuum.more.title:Mais`;
  protected readonly stateText = stateText;

  /** The id of the robot picked in the sheet; until then, and when it is gone, the first one is on the page. */
  protected readonly chosen = signal<string | null>(null);
  protected readonly unit = computed<VacuumUnit | undefined>(() => {
    const units = this.store.units() ?? [];
    return units.find(({ id }) => id === this.chosen()) ?? units[0];
  });
  /** The search and the steps to connect take the place of the robot. */
  protected readonly connecting = signal(false);
  /** The robot the header speaks of. */
  protected readonly shown = computed(() => (this.connecting() ? undefined : this.unit()));
  protected readonly several = computed(
    () => !this.connecting() && (this.store.units()?.length ?? 0) > 1,
  );
  protected readonly name = computed(
    () => this.shown()?.name ?? $localize`:@@module.vacuum.title:Aspirador`,
  );
  protected readonly nameSize = computed(() => {
    const letters = this.name().length;
    if (letters <= SHORT_NAME) return 'short';
    return letters <= MEDIUM_NAME ? 'medium' : 'long';
  });
  protected readonly switchLabel = computed(
    () => $localize`:@@vacuum.header.switch:${this.name()}:name:, trocar de robô`,
  );
  protected readonly switching = signal(false);
  protected readonly moreOpen = signal(false);
  private readonly moreSheet = viewChild<CardSheet>('sheet');
  private readonly wayOut = viewChild<ElementRef<HTMLButtonElement>>('wayOut');
  /** The robot whose key the sheet gives to a PC. */
  protected readonly usingPc = signal<VacuumUnit | null>(null);
  /** The robot that the window asks about. */
  protected readonly forgetting = signal<VacuumUnit | null>(null);

  /** The note of the last command, when it is of the robot on the page. */
  private readonly note = computed(() => {
    const note = this.store.note();
    return note?.unit === this.unit()?.id ? note : null;
  });
  protected readonly phase = computed<TvPhase>(() => {
    const [unit, note] = [this.shown(), this.note()];
    if (!unit) return 'connecting';
    return note?.kind === 'failed' && note.code === 'uncertain' ? 'no-reply' : phaseOf(unit);
  });
  protected readonly progress = computed(() => {
    switch (this.note()?.kind) {
      case 'sending':
        return $localize`:@@vacuum.note.sending:Enviando`;
      case 'reading':
        return $localize`:@@vacuum.note.reading:Lendo o robô`;
      case 'confirmed':
        return $localize`:@@vacuum.note.confirmed:Confirmado pelo robô`;
      default:
        return '';
    }
  });
  protected readonly notice = computed(() => {
    const note = this.note();
    if (note?.kind === 'failed')
      return { text: note.text, warn: note.code === 'uncertain', again: note.code === 'uncertain' };
    const error = errorOf(this.unit());
    return (
      error && {
        text: $localize`:@@vacuum.error:Erro do robô: ${error}:error:`,
        warn: false,
        again: false,
      }
    );
  });

  protected readonly cleaning = computed(() => controlOf(this.unit(), 'cleaning'));
  protected readonly dock = computed(() => controlOf(this.unit(), 'dock'));
  protected readonly inSight = computed(() => controlsInSight(this.unit()));
  protected readonly more = computed(() => controlsInMore(this.unit()));
  /** An own robot always has "Usar pelo PC"; without the app, a received one that does not answer has no row. */
  protected readonly hasMenu = computed(() => {
    const unit = this.shown();
    return !!unit && (!unit.received || this.store.byPhone || this.more().length > 0);
  });
  private readonly lost = computed(() => !!this.shown()?.failure);
  /** Whose a received robot is; nothing after the end of the access, which the page tells. */
  protected readonly owner = computed(() => {
    const unit = this.shown();
    return unit?.failure === 'ended' ? null : this.store.holders()[unit?.sharedBy ?? ''];
  });

  /** A browser has nothing to show to an account without a robot, and nothing to look for one with. */
  private readonly nothing = computed(
    () => !this.store.byPhone && this.store.units()?.length === 0 && !this.store.failure(),
  );

  protected readonly waiting = computed(() => {
    const unit = this.unit();
    if (unit) return !unit.controls && !unit.failure;
    return this.nothing() || (this.store.units() === null && !this.store.failure());
  });
  /** Why there is no control to show, or `null` with one. */
  protected readonly blank = computed<VacuumBlank | null>(() => {
    const unit = this.unit();
    const failure = unit ? unit.failure : this.store.failure();
    if (failure) {
      const way = unit?.way ?? (this.store.byPhone ? 'phone' : 'pc');
      return blankOf(failure, way, unit?.received);
    }
    if (unit) return null;
    return {
      title: $localize`:@@vacuum.none.title:Nenhum Robô Conectado`,
      text: this.store.needsPermission()
        ? $localize`:@@vacuum.none.permission:O Android vai pedir para o app falar com os aparelhos da casa.`
        : $localize`:@@vacuum.none:O celular precisa estar no Wi-Fi do robô.`,
      way: 'search',
      action: SEARCH,
    };
  });

  constructor() {
    const doc = inject(DOCUMENT);
    const seen = () => {
      if (doc.visibilityState === 'visible') void this.store.refresh();
    };
    doc.addEventListener('visibilitychange', seen);
    inject(DestroyRef).onDestroy(() => doc.removeEventListener('visibilitychange', seen));
    void this.store.open();
    const router = inject(Router);
    effect(() => {
      if (this.nothing()) void router.navigateByUrl('/', { replaceUrl: true });
    });
    effect(() => {
      // The page says why the robot stopped answering, and nobody reads it behind the menu.
      if (this.lost() || !this.hasMenu()) untracked(this.moreSheet)?.close();
    });
  }

  /** The button that opened the menu is gone when its rows are: the keyboard goes on from the way out. */
  protected closeMore(): void {
    this.moreOpen.set(false);
    if (this.hasMenu()) return;
    // Without an animation the menu closes before the way out is drawn.
    afterNextRender(() => this.wayOut()?.nativeElement.focus(), { injector: this.injector });
  }

  /** A PC may have the key now, or not any more. */
  protected leavePcs(): void {
    this.usingPc.set(null);
    void this.store.refresh();
  }

  protected leave({ way }: VacuumBlank): void {
    if (way === 'search') this.connecting.set(true);
    else this.again();
  }

  protected again(): void {
    void this.store.again(this.unit()?.id);
  }

  protected open(id: string): void {
    this.chosen.set(id);
    this.connecting.set(false);
    // One that did not answer before the search has just answered it.
    if (this.unit()?.failure) this.again();
  }
}
