import { TestBed } from '@angular/core/testing';
import { UnsavedWork } from '../../../core/pwa/unsaved-work';
import { TrainingHeaderActions } from '../shell/training-header-actions';
import { fixture, open, setupLiveSession, stubs, title, view } from './live-session-test-kit';

describe('LiveSession', () => {
  setupLiveSession();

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
});
