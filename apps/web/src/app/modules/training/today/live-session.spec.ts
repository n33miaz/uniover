import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { UnsavedWork } from '../../../core/pwa/unsaved-work';
import { localSet } from '../data/progress/progress-data-test-kit';
import { RestTimerService } from '../data/session-live/rest-timer.service';
import { WakeLockService } from '../data/session-live/wake-lock.service';
import type { LocalSet } from '../data/sessions/session';
import { localExercise } from '../data/sync/training-test-kit';
import { EXERCISE_ILLUSTRATIONS, illustrationUrl } from '../illustrations/illustration-map';
import { TrainingHeaderActions } from '../shell/training-header-actions';
import type { LiveEntry, LiveFocus, LivePlan } from './live-plan';
import type { LiveRecordState } from './live-record-state';
import { LiveSession } from './live-session';
import { LiveStore } from './live-store';
import type { FocusInfo, SetCardDefaults } from './set-card-defaults';
import { EMPTY_FIELDS, type SetFields } from './set-draft';
import { TodayStore } from './today-store';

type Banner = NonNullable<ReturnType<LiveRecordState['banner']>>;

/** The protected surface the template uses. */
interface View {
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

const illustrated = Object.keys(EXERCISE_ILLUSTRATIONS)[0];
const bench = localExercise('supino', { name: 'Supino', slug: 'no-drawing', instructions: [] });

const focusOf = (overrides: Partial<LiveFocus> = {}): LiveFocus => ({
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

const entry = (key: string, exerciseId: string, planExerciseId = exerciseId): LiveEntry => ({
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

const infoOf = (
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

const defaultsOf = (overrides: Partial<SetCardDefaults> = {}): SetCardDefaults => ({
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

describe('LiveSession', () => {
  let stubs: ReturnType<typeof createStubs>;
  let fixture: ComponentFixture<LiveSession>;
  let view: View;
  let finished: string[];
  let completed: number;
  let discarded: number;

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

  function open(): View {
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

  const title = () => (fixture.nativeElement as HTMLElement).querySelector('h2');
  const dock = () => (fixture.nativeElement as HTMLElement).querySelector('button');

  describe('lifecycle', () => {
    it('restores the rest timer and focuses the title on open', async () => {
      open();
      await fixture.whenStable();
      expect(stubs.timer.restore).toHaveBeenCalledOnce();
      expect(document.activeElement).toBe(title());
    });

    it('registers the header menu, and removes it and releases the screen on destroy', () => {
      open();
      const header = TestBed.inject(TrainingHeaderActions);
      expect(header.actions().map((action) => action.id)).toEqual(['live-menu']);
      header.actions()[0].run();
      expect(view.sheet()).toBe('menu');

      fixture.destroy();
      expect(header.actions()).toEqual([]);
      expect(stubs.wake.release).toHaveBeenCalledOnce();
    });

    it('holds the automatic reload only while the session is unfinished', () => {
      open();
      const unsaved = TestBed.inject(UnsavedWork);
      expect(unsaved.hasUnsaved()).toBe(false);
      stubs.live.session.set({ finishedAt: null });
      expect(unsaved.isInUse()).toBe(true);
      expect(unsaved.needsConfirmation()).toBe(false);
      stubs.live.session.set({ finishedAt: 1 });
      expect(unsaved.hasUnsaved()).toBe(false);
    });

    it('reports whether the device can vibrate', () => {
      Object.defineProperty(navigator, 'vibrate', { configurable: true, value: () => true });
      expect(open().canVibrate).toBe(true);
      fixture.destroy();
      Object.defineProperty(navigator, 'vibrate', { configurable: true, value: undefined });
      expect(open().canVibrate).toBe(false);
    });
  });

  describe('set card', () => {
    const apply = (defaults: SetCardDefaults | null) => {
      stubs.live.defaults.set(defaults);
      fixture.detectChanges();
    };
    const type = (weightKg: number) => {
      view.draft.set({ ...view.draft(), weightKg });
      fixture.detectChanges();
    };

    it('starts empty, then takes the defaults and refills an untouched card', () => {
      open();
      expect(view.draft()).toEqual(EMPTY_FIELDS);
      expect(view.extrasKey()).toBe('');
      apply(defaultsOf());
      expect(view.draft().weightKg).toBe(40);
      expect(view.extrasKey()).toBe('supino#1#0');
      apply(defaultsOf({ fill: 'b', fields: { ...EMPTY_FIELDS, weightKg: 45 } }));
      expect(view.draft().weightKg).toBe(45);
    });

    it('keeps typed values when the history arrives late, and resets on a new set', () => {
      open();
      apply(defaultsOf());
      type(50);
      apply(defaultsOf({ fill: 'b', fields: { ...EMPTY_FIELDS, weightKg: 45 } }));
      expect(view.draft().weightKg).toBe(50);
      apply(defaultsOf({ key: 'supino#2#1', setCount: 1 }));
      expect(view.draft().weightKg).toBe(40);
    });

    it('keeps typed values when a set is deleted, and refills an untouched card', () => {
      open();
      apply(defaultsOf({ key: 'k2', setCount: 2 }));
      type(50);
      apply(defaultsOf({ key: 'k1', setCount: 1 }));
      expect(view.draft().weightKg).toBe(50);

      apply(defaultsOf({ key: 'k3', setCount: 3 }));
      apply(defaultsOf({ key: 'k2', setCount: 2, fields: { ...EMPTY_FIELDS, weightKg: 30 } }));
      expect(view.draft().weightKg).toBe(30);
    });

    it('holds the reload as unsaved form only for typed values on a visible card', () => {
      open();
      const unsaved = TestBed.inject(UnsavedWork);
      type(10);
      expect(unsaved.needsConfirmation()).toBe(false);
      apply(defaultsOf());
      expect(unsaved.needsConfirmation()).toBe(false);
      type(50);
      expect(unsaved.needsConfirmation()).toBe(true);
      type(40);
      expect(unsaved.needsConfirmation()).toBe(false);
      type(50);
      apply(null);
      expect(unsaved.needsConfirmation()).toBe(false);
    });

    it('clears the field error when the card changes, and toggles warmup', () => {
      open();
      stubs.live.issue.set('reps');
      view.setWarmup(true);
      fixture.detectChanges();
      expect(view.draft().warmup).toBe(true);
      expect(stubs.live.issue()).toBeNull();
    });
  });

  describe('texts', () => {
    it('names the set', () => {
      open();
      expect(view.setTitle()).toBe('Série 2 de 3');
      stubs.live.focus.set(focusOf({ setNumber: 4, extra: true }));
      expect(view.setTitle()).toBe('Série extra');
      stubs.live.focus.set(focusOf({ targetSets: null, extra: true }));
      expect(view.setTitle()).toBe('Série 2');
      stubs.live.focus.set(null);
      expect(view.setTitle()).toBe('');
    });

    it('shows the rep range', () => {
      open();
      expect(view.repsRange()).toBe('8–12');
      stubs.live.focus.set(focusOf({ repMin: 5, repMax: 5 }));
      expect(view.repsRange()).toBe('5');
      stubs.live.focus.set(null);
      expect(view.repsRange()).toBe('');
    });

    it('tags only what is out of the ordinary', () => {
      open();
      expect(view.tags()).toEqual([]);
      stubs.live.focus.set(focusOf({ swapped: true, supersetGroup: 0, position: null }));
      expect(view.tags()).toEqual(['trocado só hoje', 'supersérie']);
      stubs.live.routine.set({});
      expect(view.tags()).toEqual(['trocado só hoje', 'supersérie', 'extra']);
      stubs.live.focus.set(null);
      expect(view.tags()).toEqual([]);
    });

    it('gives the position of the exercise in the plan', () => {
      open();
      expect(view.positionText()).toBe('');
      const plan = (entries: LiveEntry[]) =>
        stubs.live.plan.set({ entries, focus: null, planDone: false });
      plan([entry('item:1', 'supino')]);
      expect(view.positionText()).toBe('1 exercício');
      plan([entry('item:0', 'remada'), entry('item:1', 'supino')]);
      expect(view.positionText()).toBe('2 de 2 exercícios');
      stubs.live.focus.set(null);
      expect(view.positionText()).toBe('');
    });

    it('shows last time, the suggestion and the first time only for the exercise in focus', () => {
      open();
      const read = () => [view.lastText(), view.suggestion(), view.firstTime()];
      expect(read()).toEqual([null, null, false]);

      const sets = [{ weightKg: 40, reps: 10, durationS: null }];
      stubs.live.info.set(infoOf({ exerciseId: 'other', sets, weightKg: 45 }));
      expect(read()).toEqual([null, null, false]);

      stubs.live.info.set(infoOf({ sets, weightKg: 45 }));
      expect(view.lastText()).toContain('40');
      expect(view.suggestion()?.text).toBe('45 kg × 8–12');
      expect(view.suggestion()?.reason).toContain('topo da faixa');
      expect(view.firstTime()).toBe(false);

      stubs.live.info.set(infoOf({ sets: [] }));
      expect(read()).toEqual([null, null, false]);
      stubs.live.info.set(infoOf({ sets: null }));
      expect(read()).toEqual([null, null, true]);

      stubs.live.info.set(infoOf({ sets, weightKg: 45 }));
      stubs.live.focusExercise.set(localExercise('supino', { recordType: 'reps_only' }));
      expect(view.suggestion()).toBeNull();
      stubs.live.focusExercise.set(undefined);
      expect(read()).toEqual([null, null, false]);
    });

    it('lists done sets, numbering only working sets', () => {
      open();
      stubs.live.focusSets.set([
        localSet('w', 's', { setType: 'warmup' }),
        localSet('a', 's', { rpe: 8, note: 'ok' }),
        localSet('b', 's'),
      ]);
      stubs.live.recordFlags.set(new Set(['b']));
      expect(view.doneRows().map((row) => [row.number, row.detail, row.record])).toEqual([
        [0, 'aquecimento', false],
        [1, 'esforço 8 · ok', false],
        [2, '', true],
      ]);
      expect(view.doneRows()[2].text).toContain('40');
      stubs.live.focusExercise.set(undefined);
      expect(view.doneRows()).toEqual([]);
    });

    it('describes records with one line per mark, rounding the estimate', () => {
      open();
      expect(view.bannerLines()).toEqual([]);
      expect(view.recordText()).toBeNull();
      stubs.live.banner.set({ maxWeight: null, oneRepMax: null } as Banner);
      expect(view.recordText()).toBeNull();
      stubs.live.banner.set({
        maxWeight: { weightKg: 50, previousKg: 45 },
        oneRepMax: { valueKg: 66.66, previousKg: 60.04 },
      } as Banner);
      expect(view.recordText()).toBe(
        'carga máxima 50 kg (antes 45 kg)\n1RM estimado 66,7 kg (antes 60 kg)',
      );
    });

    it('announces the end of rest and the pending sets', () => {
      open();
      expect(view.restOverText()).toBe('');
      expect(view.awaitingText()).toBeNull();
      stubs.timer.over.set(true);
      stubs.today.awaitingSets.set(1);
      expect(view.restOverText()).toBe('Descanso terminou');
      expect(view.awaitingText()).toBe('1 série aguardando envio');
      stubs.today.awaitingSets.set(3);
      expect(view.awaitingText()).toBe('3 séries aguardando envio');
    });
  });

  describe('exercise data', () => {
    it('has a thumbnail only for an illustrated exercise', () => {
      open();
      expect(view.thumb()).toBeNull();
      stubs.live.focusExercise.set(localExercise('x', { slug: illustrated }));
      expect(view.thumb()).toBe(illustrationUrl(EXERCISE_ILLUSTRATIONS[illustrated].frames[0]));
      stubs.live.focusExercise.set(undefined);
      expect(view.thumb()).toBeNull();
    });

    it('offers steps when there are instructions or a drawing', () => {
      open();
      expect(view.hasSteps()).toBe(false);
      stubs.live.focusExercise.set(
        localExercise('x', { slug: 'no-drawing', instructions: ['Desça'] }),
      );
      expect(view.hasSteps()).toBe(true);
      stubs.live.focusExercise.set(localExercise('x', { slug: illustrated, instructions: [] }));
      expect(view.hasSteps()).toBe(true);
      stubs.live.focusExercise.set(undefined);
      expect(view.hasSteps()).toBe(false);
    });

    it('can switch only with a routine item in focus', () => {
      open();
      expect(view.canSwitch()).toBe(true);
      stubs.live.focus.set(focusOf({ itemId: null }));
      expect(view.canSwitch()).toBe(false);
      stubs.live.focus.set(null);
      expect(view.canSwitch()).toBe(false);
    });

    it('excludes the routine from swaps, except the original of a swapped exercise', () => {
      open();
      expect([...view.names()]).toEqual([['supino', 'Supino']]);
      stubs.live.plan.set({
        entries: [entry('item:1', 'halter', 'supino')],
        focus: null,
        planDone: false,
      });
      expect(view.swapExcluded()).toEqual(['halter', 'supino']);
      stubs.live.focus.set(focusOf({ swapped: true }));
      expect(view.swapExcluded()).toEqual(['halter']);
      stubs.live.focus.set(null);
      expect(view.swapExcluded()).toEqual(['halter', 'supino']);
    });
  });

  describe('completing a set', () => {
    it.each(['invalid', 'failed', 'saved'])(
      'focuses the main button after "%s"',
      async (result) => {
        stubs.live.completeSet.mockResolvedValue(result);
        open();
        await view.complete();
        expect(document.activeElement).toBe(dock());
        expect(completed).toBe(0);
        expect(stubs.timer.skip).not.toHaveBeenCalled();
      },
    );

    it('leaves the focus alone for an ignored tap', async () => {
      stubs.live.completeSet.mockResolvedValue('ignored');
      stubs.live.closesExercise.mockReturnValue(true);
      open();
      await fixture.whenStable();
      await view.complete();
      expect(document.activeElement).toBe(title());
      expect(completed).toBe(0);
    });

    it('focuses the title while resting and reports the exercise it closes', async () => {
      stubs.live.closesExercise.mockReturnValue(true);
      stubs.timer.active.set(true);
      open();
      dock()!.focus();
      await view.complete();
      expect(document.activeElement).toBe(title());
      expect(completed).toBe(1);
      expect(stubs.timer.skip).not.toHaveBeenCalled();
    });

    it('does not report completion when saving fails', async () => {
      stubs.live.closesExercise.mockReturnValue(true);
      stubs.live.completeSet.mockResolvedValue('failed');
      open();
      await view.complete();
      expect(completed).toBe(0);
    });

    it('skips the rest and returns after an extra working set', async () => {
      stubs.live.focus.set(focusOf({ extra: true }));
      open();
      await view.complete();
      expect(stubs.timer.skip).toHaveBeenCalledOnce();
      expect(completed).toBe(1);
    });

    it('stays on the exercise after an extra warmup set', async () => {
      stubs.live.focus.set(focusOf({ extra: true }));
      stubs.live.closesExercise.mockReturnValue(true);
      open();
      view.setWarmup(true);
      await view.complete();
      expect(stubs.timer.skip).not.toHaveBeenCalled();
      expect(completed).toBe(0);
    });

    it('does not treat an exercise outside the routine as an extra set', async () => {
      stubs.live.focus.set(focusOf({ itemId: null, extra: true }));
      open();
      await view.complete();
      expect(completed).toBe(0);
    });
  });

  describe('main button', () => {
    it('completes the set in focus', async () => {
      open();
      await view.primary();
      expect(stubs.live.completeSet).toHaveBeenCalledWith(EMPTY_FIELDS);
    });

    it('finishes the workout when the plan is done', async () => {
      stubs.live.focus.set(null);
      stubs.live.plan.set({ entries: [], focus: null, planDone: true });
      open();
      await view.primary();
      expect(finished).toEqual(['session-1']);
    });

    it('opens the exercise chooser with nothing in focus', async () => {
      stubs.live.focus.set(null);
      open();
      await view.primary();
      expect(view.sheet()).toBe('add');
      expect(stubs.live.completeSet).not.toHaveBeenCalled();
    });
  });

  describe('menu and sheets', () => {
    it.each(['steps', 'swap', 'plan', 'add'])('opens the %s sheet', async (action) => {
      await open().onMenu(action);
      expect(view.sheet()).toBe(action);
    });

    it('skips the current exercise and says how to get back', async () => {
      await open().onMenu('skip');
      expect(view.sheet()).toBeNull();
      expect(stubs.live.skipCurrent).toHaveBeenCalledOnce();
      expect(stubs.live.say).toHaveBeenCalledWith(expect.stringContaining('pulado'), 'info');
    });

    it('follows the plan again, and chooses an entry', async () => {
      await open().onMenu('follow');
      expect(stubs.live.choose).toHaveBeenLastCalledWith(null);
      await view.onMenu('plan');
      await view.chooseEntry('item:2');
      expect(stubs.live.choose).toHaveBeenLastCalledWith('item:2');
      expect(view.sheet()).toBeNull();
    });

    it('opens the editor for a done set', () => {
      const set = localSet('a', 's');
      open().openEdit(set);
      expect(view.editing()).toBe(set);
      expect(view.sheet()).toBe('edit');
    });

    it('explains a swap refused because the exercise is in the routine', async () => {
      stubs.live.swapCurrent.mockResolvedValue('in-routine');
      await open().swapTo(bench);
      expect(stubs.live.say).toHaveBeenCalledWith(expect.stringContaining('já está'), 'warn');
    });

    it('confirms a swap by name', async () => {
      await open().swapTo(bench);
      expect(stubs.live.say).toHaveBeenCalledWith('Hoje você faz Supino no lugar.', 'info');
    });

    it.each(['restored', 'not-allowed'])('stays quiet for a "%s" swap', async (outcome) => {
      stubs.live.swapCurrent.mockResolvedValue(outcome);
      await open().swapTo(bench);
      expect(stubs.live.say).not.toHaveBeenCalled();
    });

    it('adds an exercise', async () => {
      await open().addTo(bench);
      expect(stubs.live.addExercise).toHaveBeenCalledWith(bench);
    });
  });

  describe('keep the screen on', () => {
    it('releases when switched off', async () => {
      await open().onScreen(false);
      expect(stubs.wake.release).toHaveBeenCalledOnce();
      expect(stubs.wake.request).not.toHaveBeenCalled();
      expect(view.screenRefused()).toBe(false);
    });

    it('stays on when granted', async () => {
      await open().onScreen(true);
      expect(stubs.wake.release).not.toHaveBeenCalled();
      expect(view.screenRefused()).toBe(false);
    });

    it.each([true, false])('turns back off when refused (supported: %s)', async (supported) => {
      stubs.wake.supported.set(supported);
      stubs.wake.request.mockResolvedValue(false);
      await open().onScreen(true);
      expect(stubs.wake.release).toHaveBeenCalledOnce();
      expect(view.screenRefused()).toBe(supported);
    });
  });

  describe('the bars of the sets', () => {
    it('has one per planned set, filled up to the one before the current', () => {
      stubs.live.focus.set(focusOf({ setNumber: 3, targetSets: 4 }));
      open();
      expect(view.steps()).toEqual([true, true, false, false]);
    });

    it('has none without a goal, or past it', () => {
      stubs.live.focus.set(focusOf({ setNumber: 1, targetSets: null, extra: true }));
      open();
      expect(view.steps()).toEqual([]);
      stubs.live.focus.set(focusOf({ setNumber: 5, targetSets: 4, extra: true }));
      expect(view.steps()).toEqual([]);
      stubs.live.focus.set(null);
      expect(view.steps()).toEqual([]);
    });
  });

  describe('leaving an exercise', () => {
    it('ends the exercise from the rest card', async () => {
      await open().finishExerciseFromRest();
      expect(stubs.timer.skip).toHaveBeenCalledOnce();
      expect(stubs.live.finishExercise).toHaveBeenCalledWith('item:1');
      expect(completed).toBe(1);
    });

    it('stays when the exercise cannot be finished', async () => {
      stubs.live.finishExercise.mockResolvedValue(false);
      await open().finishExerciseFromRest();
      expect(completed).toBe(0);
    });

    it('leaves an exercise outside the routine without finishing an item', async () => {
      stubs.live.focus.set(focusOf({ itemId: null }));
      await open().finishExerciseFromRest();
      expect(stubs.live.finishExercise).not.toHaveBeenCalled();
      expect(completed).toBe(1);
    });

    it('only stops the clock with nothing in focus', async () => {
      stubs.live.focus.set(null);
      await open().finishExerciseFromRest();
      expect(stubs.timer.skip).toHaveBeenCalledOnce();
      expect(completed).toBe(0);
    });

    it('returns to the day after a finished exercise', async () => {
      await open().returnAfterExercise();
      expect(stubs.timer.skip).toHaveBeenCalledOnce();
      expect(completed).toBe(1);
    });
  });

  describe('ending the workout', () => {
    it.each(['finish', 'discard'])(
      '%s: leaves, releases the screen and reports',
      async (action) => {
        await open().onMenu('plan');
        await view.onMenu(action);
        expect(view.leaving()).toBe(true);
        expect(view.sheet()).toBeNull();
        expect(stubs.wake.release).toHaveBeenCalledOnce();
        expect(finished).toEqual(action === 'finish' ? ['session-1'] : []);
        expect(discarded).toBe(action === 'discard' ? 1 : 0);
      },
    );

    it.each(['finish', 'discard'])('%s: stays on the screen when refused', async (action) => {
      stubs.live.finish.mockResolvedValue(null);
      stubs.live.discard.mockResolvedValue(false);
      await open().onMenu('plan');
      await view.onMenu(action);
      expect(view.leaving()).toBe(false);
      expect(view.sheet()).toBe('plan');
      expect(stubs.wake.release).not.toHaveBeenCalled();
      expect(finished).toEqual([]);
      expect(discarded).toBe(0);
    });
  });
});
