import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { Router } from '@angular/router';
import { QUEUE_RUNTIME } from '../../../core/offline-queue/queue-ports';
import { SessionRepository } from '../data/sessions/session-repository';
import { addDays, civilDateOf, deviceTimeZone, startOfDay } from '../domain/progress/calendar';
import { isoWeekday, routinesOnWeekday } from '../domain/routines/week-plan';
import type { RoutineEntry } from '../routines/routine-stats';
import { TodayGlyph } from '../today/today-glyph';
import { TodayStore } from '../today/today-store';
import { ageLabel } from '../today/today-text';

/** What the card shows of a workout: one line above its name, and the lines below. */
interface Workout {
  readonly eyebrow: string;
  readonly name: string | null;
  readonly meta: readonly string[];
  readonly action?: { readonly label: string; readonly run: () => void };
}

interface Blank {
  readonly title: string;
  readonly text: string;
}

const WEEKDAY = new Intl.DateTimeFormat('pt-BR', { weekday: 'long' });

/** The workout of today, or the next one, as the tab "Hoje" decides it, and how the week goes so far. */
@Component({
  selector: 'app-training-day-card',
  imports: [TodayGlyph],
  providers: [TodayStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './training-home-card.css',
  host: { '(document:visibilitychange)': 'refreshDay()', '(window:pageshow)': 'refreshDay()' },
  template: `
    @if (blank(); as blank) {
      <div class="calm">
        <p class="title">{{ blank.title }}</p>
        <p class="text">{{ blank.text }}</p>
      </div>
    } @else if (workout(); as workout) {
      <div class="box">
        <div class="words">
          <p class="eyebrow">{{ workout.eyebrow }}</p>
          @if (workout.name; as name) {
            <p class="name" [class.long]="name.length > 18" [title]="name">{{ name }}</p>
          }
          @if (full()) {
            <p class="alert" role="alert" i18n="@@training.today.storage-full">
              O aparelho está sem espaço: o treino não foi aberto.
            </p>
          } @else {
            <p class="meta">{{ workout.meta.join(' · ') }}</p>
          }
        </div>
        @if (workout.action; as action) {
          <button type="button" class="key" (click)="action.run()">
            <app-today-glyph name="play" />
            {{ action.label }}
          </button>
        }
      </div>
    } @else {
      <div class="box" aria-hidden="true">
        <span class="ui-skeleton"></span>
        <span class="ui-skeleton"></span>
      </div>
    }
  `,
})
export class TrainingDayCard {
  /** Its card is the one in front: only then it reads, and it reads again when the card comes back. */
  readonly current = input(false);

  private readonly store = inject(TodayStore);
  private readonly sessions = inject(SessionRepository);
  private readonly router = inject(Router);
  private readonly runtime = inject(QUEUE_RUNTIME);

  /** A workout that began today is finished; `null` until it is read. */
  private readonly done = signal<boolean | null>(null);
  protected readonly full = signal(false);
  private starting = false;
  private destroyed = false;

  private readonly ready = computed(
    () =>
      this.store.ready() &&
      this.store.homeReady() &&
      this.store.catalogCount() !== null &&
      this.done() !== null,
  );

  protected readonly blank = computed<Blank | null>(() => {
    if (!this.ready() || this.store.active()) return null;
    const other = this.store.otherDevice();
    if (other)
      return {
        title: $localize`:@@training.today.blocked-title:Treino Aberto em Outro Aparelho`,
        text: $localize`:@@training.today.blocked-age:aberto ${ageLabel(other.ageMs)}`,
      };
    if (this.store.entries().length > 0) return null;
    // Without the exercises this device never read the account: what it has says nothing of the workouts.
    return this.store.catalogCount() === 0
      ? {
          title: $localize`:@@home-card.training.first:Abra o Treino uma Vez`,
          text: $localize`:@@home-card.training.first-text:Os seus treinos chegam a este aparelho na primeira abertura.`,
        }
      : {
          title: $localize`:@@training.today.empty-title:Sem Rotinas Ainda`,
          text: $localize`:@@home-card.training.empty-text:Abra o Treino para montar a sua.`,
        };
  });

  protected readonly workout = computed<Workout | null>(() => {
    if (!this.ready()) return null;
    if (this.store.active()) return this.running();
    const entry = this.store.selected();
    if (this.done())
      return this.upcoming($localize`:@@home-card.training.done:Treino de Hoje Feito`);
    if (!entry) return this.upcoming($localize`:@@training.today.rest-title:Dia de Descanso`);
    const canStart = this.store.catalogCount() !== 0;
    return {
      eyebrow: $localize`:@@home-card.training.today:Treino de Hoje`,
      name: entry.routine.name,
      meta: [exercisesText(entry.exercises), this.week()],
      action: canStart
        ? {
            label: $localize`:@@home-card.training.start:Começar`,
            run: () => void this.start(entry.routine.id),
          }
        : undefined,
    };
  });

  /** How many workouts the week has so far. */
  private readonly week = computed(() => {
    const count = this.store.week()?.sessions ?? 0;
    if (count === 0) return $localize`:@@home-card.training.week-none:Nenhum treino na semana`;
    return count === 1
      ? $localize`:@@home-card.training.week-one:1 treino na semana`
      : $localize`:@@home-card.training.week-many:${count}:count: treinos na semana`;
  });

  constructor() {
    effect(() => {
      this.sessions.revision();
      if (!this.current()) return;
      untracked(() => this.read());
    });
    inject(DestroyRef).onDestroy(() => (this.destroyed = true));
  }

  /** The app comes back without loading again: the day may be another. */
  protected refreshDay(): void {
    if (!this.current() || document.visibilityState === 'hidden') return;
    this.read();
  }

  /** The open workout too: it may have started or ended where this page does not hear of it. */
  private read(): void {
    void this.store.loadCore();
    void this.store.loadHome();
    void this.readDone();
  }

  private async readDone(): Promise<void> {
    const [now, zone] = [this.runtime.now(), deviceTimeZone()];
    try {
      const today = startOfDay(civilDateOf(now, zone), zone);
      const sessions = await this.sessions.sessionsBetween(today, now);
      this.done.set(sessions.some(({ finishedAt }) => finishedAt !== null));
    } catch {
      // Without the database the card says what it has, as the tab does.
      this.done.set(false);
    }
  }

  private running(): Workout {
    const { done, planned } = this.store.activeProgress() ?? { done: 0, planned: 0 };
    const progress =
      planned > 0
        ? $localize`:@@training.today.running-progress:${done}:done: de ${planned}:planned: séries`
        : done === 1
          ? $localize`:@@training.today.running-one:1 série feita`
          : $localize`:@@training.today.running-many:${done}:done: séries feitas`;
    return {
      eyebrow: $localize`:@@training.today.running:Treino em Andamento`,
      name: this.store.activeRoutine()?.name ?? $localize`:@@training.today.free-name:Treino Livre`,
      meta: [progress, this.week()],
      action: {
        label: $localize`:@@home-card.training.continue:Continuar`,
        run: () => void this.router.navigateByUrl('/treino/sessao'),
      },
    };
  }

  /** Nothing more for today: the next day with a workout in the program, or the next one of the sequence, which has no day. */
  private upcoming(eyebrow: string): Workout {
    const programId = this.store.programId();
    const next = programId === null ? null : this.planned(programId);
    if (!next) {
      const entry = programId === null ? this.store.selected() : undefined;
      return {
        eyebrow,
        name: entry?.routine.name ?? null,
        meta: entry
          ? [$localize`:@@home-card.training.next:Próximo treino`, this.week()]
          : [this.week()],
      };
    }
    const day = next.day;
    return {
      eyebrow,
      name: next.entry?.routine.name ?? null,
      meta: [$localize`:@@home-card.training.next-day:Próximo: ${day}:day:`, this.week()],
    };
  }

  private planned(programId: string): { day: string; entry: RoutineEntry | undefined } | null {
    const entries = this.store.entries();
    const zone = deviceTimeZone();
    const today = civilDateOf(this.runtime.now(), zone);
    for (let ahead = 1; ahead <= 7; ahead++) {
      const at = startOfDay(addDays(today, ahead), zone);
      const ids = routinesOnWeekday(
        entries.map(({ routine }) => routine),
        isoWeekday(at),
        programId,
      ).map(({ id }) => id);
      if (ids.length === 0) continue;
      const those = entries.filter(({ routine }) => ids.includes(routine.id));
      return {
        day: ahead === 1 ? $localize`:@@home-card.training.tomorrow:amanhã` : WEEKDAY.format(at),
        // Several that take turns: only the one the sequence already names is sure.
        entry: those.length === 1 ? those[0] : those.find(({ next }) => next),
      };
    }
    return null;
  }

  /** Straight into the workout; what still asks something of the person is asked by the module. */
  private async start(routineId: string): Promise<void> {
    if (this.starting) return;
    this.starting = true;
    this.full.set(false);
    try {
      const outcome = await this.store.start(routineId);
      // The person may be on another card or page by now: nothing takes them from there.
      const here = !this.destroyed && this.current();
      if (outcome === 'started' || outcome === 'resumed') {
        if (here) await this.router.navigateByUrl('/treino/sessao');
      } else if (outcome === 'program-choice') {
        if (here) await this.router.navigateByUrl('/treino');
      } else if (outcome === 'blocked') await this.store.loadCore();
      else if (outcome === 'storage-full') this.full.set(true);
    } finally {
      this.starting = false;
    }
  }
}

function exercisesText(count: number): string {
  return count === 1
    ? $localize`:@@training.today.exercises-one:1 exercício`
    : $localize`:@@training.today.exercises-many:${count}:count: exercícios`;
}
