import { TestBed } from '@angular/core/testing';
import { FakePcStore } from '../pc-test-kit';
import { LONG_PRESS_MS } from '../input/pad-gesture';
import { MousePage } from './mouse.page';
import { pointerOn, setUpMousePage } from './mouse.page-test-kit';

describe('MousePage', () => {
  let store: FakePcStore;
  let fixture: ReturnType<typeof TestBed.createComponent<MousePage>>;
  let root: HTMLElement;

  const pad = () => root.querySelector<HTMLElement>('.pad')!;
  const pointer = pointerOn(pad);

  beforeEach(() => {
    ({ store, fixture, root } = setUpMousePage());
  });

  afterEach(() => fixture.destroy());

  describe('long press', () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
    afterEach(() => vi.useRealTimers());

    it('a finger held still presses the left button and lifting it releases, with no click', () => {
      pointer('pointerdown', 1, 100, 100, 0);
      vi.advanceTimersByTime(LONG_PRESS_MS - 1);
      expect(store.startDrag).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(store.startDrag).toHaveBeenCalledTimes(1);
      expect(store.release).not.toHaveBeenCalled();
      pointer('pointerup', 1, 100, 100, 700);
      // O dedo não vai mais tentar de novo: o soltar insiste.
      expect(store.release).toHaveBeenCalledExactlyOnceWith({ persistent: true });
      expect(store.click).not.toHaveBeenCalled();
    });

    it('moving while pressed drags: the pointer follows the finger', () => {
      pointer('pointerdown', 1, 100, 100, 0);
      vi.advanceTimersByTime(700);
      pointer('pointermove', 1, 130, 110, 520);
      expect(store.movePointer).toHaveBeenCalledWith(30, 10, expect.any(Number));
      pointer('pointerup', 1, 130, 110, 560);
      expect(store.release).toHaveBeenCalledTimes(1);
    });

    it('a system cancel while pressed releases the button', () => {
      pointer('pointerdown', 1, 100, 100, 0);
      vi.advanceTimersByTime(700);
      pointer('pointercancel', 1, 100, 100, 520);
      expect(store.release).toHaveBeenCalledTimes(1);
    });

    it('leaving the screen while pressed releases the button', () => {
      pointer('pointerdown', 1, 100, 100, 0);
      vi.advanceTimersByTime(700);
      fixture.destroy();
      expect(store.release).toHaveBeenCalled();
    });

    it('when the Drag button already holds the left button, a long press does not take it over', () => {
      store.dragging.set(true);
      pointer('pointerdown', 1, 100, 100, 0);
      vi.advanceTimersByTime(700);
      pointer('pointerup', 1, 100, 100, 600);
      expect(store.startDrag).not.toHaveBeenCalled();
      expect(store.release).not.toHaveBeenCalled();
    });

    it('when the Drag button press is still on its way, a long press does not take it over or release it', () => {
      store.buttonBusy = true;
      pointer('pointerdown', 1, 100, 100, 0);
      vi.advanceTimersByTime(700);
      pointer('pointerup', 1, 100, 100, 800);
      expect(store.startDrag).not.toHaveBeenCalled();
      expect(store.release).not.toHaveBeenCalled();
    });

    it('shows the grab at once (before the PC answers) and takes it away when the finger leaves', () => {
      pointer('pointerdown', 1, 100, 100, 0);
      vi.advanceTimersByTime(700);
      fixture.detectChanges();
      expect(pad().classList.contains('holding')).toBe(true);
      expect(root.querySelector('.holding-label')?.textContent?.trim()).toBe('Arrastando');
      pointer('pointerup', 1, 100, 100, 800);
      fixture.detectChanges();
      expect(pad().classList.contains('holding')).toBe(false);
      expect(root.querySelector('.holding-label')?.textContent?.trim()).toBe('');
    });

    it('keeps one live region in the DOM and only its text changes', () => {
      const region = () => root.querySelector('.holding-label')!;
      const before = region();
      expect(before.getAttribute('role')).toBe('status');
      pointer('pointerdown', 1, 100, 100, 0);
      vi.advanceTimersByTime(700);
      fixture.detectChanges();
      expect(region()).toBe(before);
      expect(region().textContent?.trim()).toBe('Arrastando');
      pointer('pointerup', 1, 100, 100, 800);
      fixture.detectChanges();
      expect(region()).toBe(before);
    });

    it('if the press could not be made, the surface stops saying it is dragging but the lift still releases (the safety UP may have failed too)', async () => {
      store.startDrag.mockResolvedValueOnce({
        kind: 'timeout',
        message: 'O PC não respondeu a tempo.',
      });
      pointer('pointerdown', 1, 100, 100, 0);
      vi.advanceTimersByTime(700);
      await Promise.resolve();
      await Promise.resolve();
      fixture.detectChanges();
      expect(pad().classList.contains('holding')).toBe(false);
      expect(root.querySelector('.holding-label')?.textContent?.trim()).toBe('');
      expect(store.release).not.toHaveBeenCalled();
      pointer('pointerup', 1, 100, 100, 800);
      expect(store.release).toHaveBeenCalledExactlyOnceWith({ persistent: true });
    });

    it('two fingers landing before the long-press time scroll as before and press nothing', () => {
      pointer('pointerdown', 1, 100, 100, 0);
      vi.advanceTimersByTime(LONG_PRESS_MS - 10);
      pointer('pointerdown', 2, 140, 100, LONG_PRESS_MS - 10);
      vi.advanceTimersByTime(1_000);
      pointer('pointermove', 1, 100, 130, 1_600);
      pointer('pointermove', 2, 140, 130, 1_600);
      expect(store.startDrag).not.toHaveBeenCalled();
      expect(store.scrollPointer).toHaveBeenCalled();
      expect(store.movePointer).not.toHaveBeenCalled();
    });

    it('a failed long press does not release a newer press (the Drag button pressed meanwhile) when the finger lifts', async () => {
      store.startDrag.mockImplementationOnce(() => {
        store.pressEpoch += 1;
        return Promise.resolve({ kind: 'timeout', message: 'O PC não respondeu a tempo.' });
      });
      pointer('pointerdown', 1, 100, 100, 0);
      vi.advanceTimersByTime(700);
      await Promise.resolve();
      await Promise.resolve();
      // O "Arrastar" é tocado com o dedo ainda na tela e começa um aperto mais novo.
      store.pressEpoch += 1;
      store.dragging.set(true);
      pointer('pointerup', 1, 100, 100, 800);
      expect(store.release).not.toHaveBeenCalled();
    });

    it('a quick tap still clicks and starts no drag', () => {
      pointer('pointerdown', 1, 100, 100, 0);
      pointer('pointerup', 1, 100, 100, 90);
      vi.advanceTimersByTime(1_000);
      expect(store.click).toHaveBeenCalledExactlyOnceWith('LEFT');
      expect(store.startDrag).not.toHaveBeenCalled();
    });

    it('shows the held state on the surface', () => {
      store.dragging.set(true);
      fixture.detectChanges();
      expect(pad().classList.contains('holding')).toBe(true);
    });
  });
});
