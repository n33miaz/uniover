import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, vi } from 'vitest';
import { RestTimerService } from '../data/session-live/rest-timer.service';
import { WakeLockService } from '../data/session-live/wake-lock.service';
import type { LocalSet } from '../data/sessions/session';
import { localExercise } from '../data/sync/training-test-kit';
import { EXERCISE_ILLUSTRATIONS } from '../illustrations/illustration-map';
import type { LiveEntry, LiveFocus, LivePlan } from './live-plan';
import type { LiveRecordState } from './live-record-state';
import { LiveSession } from './live-session';
import { LiveStore } from './live-store';
import type { FocusInfo, SetCardDefaults } from './set-card-defaults';
import { EMPTY_FIELDS, type SetFields } from './set-draft';
import { TodayStore } from './today-store';

export type Banner = NonNullable<ReturnType<LiveRecordState['banner']>>;

/** The protected surface the template uses. */
export interface View {
  sheet(): string | null;
  editing(): LocalSet | null;
  draft: { (): SetFields; set(value: SetFields): void };
  leaving(): boolean;
  canVibrate: boolean;
  setTitle(): string;
  repsRange(): string;
  thumb(): string | null;
  tags(): string[];
  positionText(): string;
  lastText(): string | null;
  suggestion(): { text: string; reason: string } | null;
  firstTime(): boolean;
  doneRows(): { number: number; text: string; detail: string; record: boolean }[];
  extrasKey(): string;
  names(): Map<string, string>;
  swapExcluded(): string[];
  bannerLines(): string[];
  recordText(): string | null;
  restOverText(): string;
  awaitingText(): string | null;
  canSwitch(): boolean;
  hasSteps(): boolean;
  setWarmup(checked: boolean): void;
  complete(): Promise<void>;
  primary(): Promise<void>;
  openEdit(set: LocalSet): void;
  onMenu(action: string): Promise<void>;
  onScreen(on: boolean): Promise<void>;
  screenRefused(): boolean;
  steps(): readonly boolean[];
  finishExerciseFromRest(): Promise<void>;
  returnAfterExercise(): Promise<void>;
  chooseEntry(key: string): Promise<void>;
  swapTo(exercise: unknown): Promise<void>;
  addTo(exercise: unknown): Promise<void>;
  finish(): Promise<void>;
}

export const illustrated = Object.keys(EXERCISE_ILLUSTRATIONS)[0];
export const bench = localExercise('supino', {
  name: 'Supino',
  slug: 'no-drawing',
  instructions: [],
});

export const focusOf = (overrides: Partial<LiveFocus> = {}): LiveFocus => ({
  key: 'item:1',
  itemId: '1',
  planExerciseId: 'supino',
  exerciseId: 'supino',
  setNumber: 2,
  targetSets: 3,
  repMin: 8,
  repMax: 12,
  restSeconds: 60,
  rest: true,
  supersetGroup: null,
  extra: false,
  swapped: false,
  position: 1,
  total: 2,
  chosen: false,
  ...overrides,
});

export const entry = (key: string, exerciseId: string, planExerciseId = exerciseId): LiveEntry => ({
  key,
  itemId: key,
  exerciseId,
  planExerciseId,
  doneSets: 0,
  targetSets: 3,
  skipped: false,
  extra: false,
  swapped: false,
});

export const infoOf = (
  overrides: {
    exerciseId?: string;
    sets?: { weightKg: number | null; reps: number | null; durationS: number | null }[] | null;
    weightKg?: number | null;
  } = {},
): FocusInfo => {
  const { exerciseId = 'supino', sets = [], weightKg = null } = overrides;
  return {
    exerciseId,
    last: sets === null ? null : { sets },
    suggestion: { weightKg, repsFrom: 8, repsTo: 12, reason: 'top-of-range' },
  } as unknown as FocusInfo;
};

export const defaultsOf = (overrides: Partial<SetCardDefaults> = {}): SetCardDefaults => ({
  key: 'supino#1#0',
  exerciseId: 'supino',
  setCount: 0,
  fill: 'a',
  fields: { ...EMPTY_FIELDS, weightKg: 40, reps: 10 },
  ...overrides,
});

function createStubs() {
  const live = {
    focus: signal<LiveFocus | null>(focusOf()),
    focusExercise: signal<ReturnType<typeof localExercise> | undefined>(bench),
    workoutName: signal('Treino A'),
    plan: signal<LivePlan>({ entries: [], focus: null, planDone: false }),
    routine: signal<object | undefined>(undefined),
    session: signal<{ finishedAt: number | null } | undefined>(undefined),
    info: signal<FocusInfo | null>(null),
    recordFlags: signal(new Set<string>()),
    focusSets: signal<LocalSet[]>([]),
    defaults: signal<SetCardDefaults | null>(null),
    exercises: signal(new Map([['supino', bench]])),
    banner: signal<Banner | null>(null),
    issue: signal<string | null>(null),
    say: vi.fn(),
    closesExercise: vi.fn(() => false),
    completeSet: vi.fn(async (): Promise<string> => 'saved'),
    skipCurrent: vi.fn(async () => undefined),
    choose: vi.fn(async () => undefined),
    finish: vi.fn(async (): Promise<string | null> => 'session-1'),
    discard: vi.fn(async () => true),
    finishExercise: vi.fn(async () => true),
    swapCurrent: vi.fn(async (): Promise<string> => 'swapped'),
    addExercise: vi.fn(async () => undefined),
  };
  const timer = {
    active: signal(false),
    over: signal(false),
    restore: vi.fn(async () => undefined),
    skip: vi.fn(async () => undefined),
  };
  const wake = {
    supported: signal(true),
    active: signal(false),
    request: vi.fn(async () => true),
    release: vi.fn(async () => undefined),
  };
  const today = { awaitingSets: signal(0) };
  return { live, timer, wake, today };
}

/** Rebuilt for each test by `setupLiveSession`; specs only read these. */
export let stubs: ReturnType<typeof createStubs>;
export let fixture: ComponentFixture<LiveSession>;
export let view: View;
export let finished: string[];
export let completed: number;
export let discarded: number;

/** Registers the TestBed hooks; call it once inside the top `describe`. */
export function setupLiveSession(): void {
  beforeEach(() => {
    stubs = createStubs();
    TestBed.configureTestingModule({
      providers: [
        { provide: LiveStore, useValue: stubs.live },
        { provide: RestTimerService, useValue: stubs.timer },
        { provide: WakeLockService, useValue: stubs.wake },
        { provide: TodayStore, useValue: stubs.today },
      ],
    });
    // Only the class is under test: the template keeps just the two focus targets.
    TestBed.overrideComponent(LiveSession, {
      set: {
        imports: [],
        templateUrl: undefined,
        template: '<h2 #title tabindex="-1">t</h2><button #dock type="button">d</button>',
        styleUrl: undefined,
        styles: [],
      },
    });
  });

  afterEach(() => {
    fixture?.destroy();
    Reflect.deleteProperty(navigator, 'vibrate');
  });
}

export function open(): View {
  finished = [];
  completed = 0;
  discarded = 0;
  fixture = TestBed.createComponent(LiveSession);
  fixture.componentInstance.finished.subscribe((id) => finished.push(id));
  fixture.componentInstance.exerciseCompleted.subscribe(() => completed++);
  fixture.componentInstance.discarded.subscribe(() => discarded++);
  document.body.appendChild(fixture.nativeElement as HTMLElement);
  fixture.detectChanges();
  view = fixture.componentInstance as unknown as View;
  return view;
}

export const title = () => (fixture.nativeElement as HTMLElement).querySelector('h2');
export const dock = () => (fixture.nativeElement as HTMLElement).querySelector('button');
