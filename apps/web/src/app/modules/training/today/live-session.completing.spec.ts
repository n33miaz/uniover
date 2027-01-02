import { EMPTY_FIELDS } from './set-draft';
import {
  completed,
  dock,
  finished,
  fixture,
  focusOf,
  open,
  setupLiveSession,
  stubs,
  title,
  view,
} from './live-session-test-kit';

describe('LiveSession', () => {
  setupLiveSession();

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
});
