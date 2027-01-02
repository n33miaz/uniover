import { localSet } from '../data/progress/progress-data-test-kit';
import {
  bench,
  discarded,
  finished,
  open,
  setupLiveSession,
  stubs,
  view,
} from './live-session-test-kit';

describe('LiveSession', () => {
  setupLiveSession();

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
