import type { LocalExercise } from '../data/catalog/exercise';
import type { LocalSet } from '../data/sessions/session';
import type { ProgressSet } from '../domain/progress/series';
import type { ExerciseHistory } from './exercise-history';
import { LiveRecordState, recordLines } from './live-record-state';
import type { SessionSet } from './records-view';

type Past = Map<string, readonly ProgressSet[]>;

const set = (id: string, weightKg: number, over: Partial<SessionSet> = {}): SessionSet => ({
  id,
  exerciseId: 'supino',
  sessionId: 'today',
  setType: 'work',
  weightKg,
  reps: 10,
  completedAt: 2_000,
  position: 1,
  ...over,
});

const pastOf = (weightKg: number): Past =>
  new Map([
    ['supino', [{ sessionId: 'old', setType: 'work', weightKg, reps: 10, completedAt: 1_000 }]],
  ]);

function setup() {
  const before = vi.fn<ExerciseHistory['before']>();
  const state = new LiveRecordState(
    { before } as unknown as ExerciseHistory,
    () => undefined,
    () => [],
  );
  return { state, before };
}

/** Uma leitura do histórico que só termina quando o teste manda. */
function deferred() {
  let resolve!: (past: Past) => void;
  const promise = new Promise<Past>((done) => (resolve = done));
  return { promise, resolve };
}

describe('recordLines', () => {
  it('leaves the name empty for an exercise that is no longer known', () => {
    const sets = [set('a', 50) as unknown as LocalSet];
    const known = new Map([['supino', { name: 'Supino' } as LocalExercise]]);

    const named = recordLines(pastOf(40), sets, known);
    const unnamed = recordLines(pastOf(40), sets, new Map());

    expect(named.map((line) => line.exerciseName)).toEqual(['Supino', 'Supino']);
    expect(unnamed).toEqual(named.map((line) => ({ ...line, exerciseName: '' })));
  });
});

describe('LiveRecordState', () => {
  it('compares against this workout when the history has no entry for the exercise', async () => {
    const { state, before } = setup();
    before.mockResolvedValue(new Map());

    state.announce('supino', 'today', [set('a', 40)], set('b', 50));
    await state.settled();

    expect(state.banner()?.maxWeight).toEqual({ previousKg: 40, weightKg: 50 });
  });

  it('keeps the notice of the newest set when an older calculation finishes late', async () => {
    const { state, before } = setup();
    const slow = deferred();
    before.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(pastOf(40));

    state.announce('supino', 'today', [], set('a', 100));
    const older = state.settled();
    state.announce('supino', 'today', [], set('b', 50));
    await state.settled();
    slow.resolve(pastOf(40));
    await older;

    expect(state.banner()?.maxWeight).toEqual({ previousKg: 40, weightKg: 50 });
  });

  it('shows no notice for a set dropped while it is still being calculated', async () => {
    const { state, before } = setup();
    const slow = deferred();
    before.mockReturnValue(slow.promise);

    state.announce('supino', 'today', [], set('a', 50));
    state.dropBannerOf('a');
    slow.resolve(pastOf(40));
    await state.settled();

    expect(state.banner()).toBeNull();
  });

  it('shows no notice, and does not reject, when the history cannot be read', async () => {
    const { state, before } = setup();
    before.mockRejectedValue(new Error('unavailable'));

    state.announce('supino', 'today', [], set('a', 50));

    await expect(state.settled()).resolves.toBeUndefined();
    expect(state.banner()).toBeNull();
  });
});
