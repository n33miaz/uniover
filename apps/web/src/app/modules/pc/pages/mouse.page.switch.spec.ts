import { TestBed } from '@angular/core/testing';
import { type FakePcStore } from '../pc-test-kit';
import { LONG_PRESS_MS } from '../input/pad-gesture';
import { PC_SWITCH_AWAY, PcSwitchAway } from '../input/switch-away';
import { MousePage } from './mouse.page';
import { useMousePage } from './mouse.page-test-kit';

describe('MousePage', () => {
  let store: FakePcStore;
  let fixture: ReturnType<typeof TestBed.createComponent<MousePage>>;
  let root: HTMLElement;
  const page = useMousePage();
  const { pointer, tapKeyboard } = page;

  beforeEach(() => {
    ({ store, fixture, root } = page);
  });

  describe('the Mouse/Screen switch', () => {
    const backMs = () => TestBed.inject(PC_SWITCH_AWAY).backMs;
    const away = () => TestBed.inject(PcSwitchAway).away();
    beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
    afterEach(() => vi.useRealTimers());

    it('steps aside when the finger moves and comes back after the last one left', () => {
      pointer('pointerdown', 1, 100, 100, 0);
      expect(away()).toBe(false);
      pointer('pointermove', 1, 130, 100, 16);
      expect(away()).toBe(true);
      vi.advanceTimersByTime(backMs() * 2);
      expect(away()).toBe(true);
      pointer('pointerup', 1, 130, 100, 32);
      vi.advanceTimersByTime(backMs() - 1);
      expect(away()).toBe(true);
      vi.advanceTimersByTime(1);
      expect(away()).toBe(false);
    });

    it('waits for the last of two fingers that scroll', () => {
      pointer('pointerdown', 1, 100, 100, 0);
      pointer('pointerdown', 2, 160, 100, 1);
      pointer('pointermove', 1, 100, 140, 16);
      pointer('pointermove', 2, 160, 140, 17);
      expect(away()).toBe(true);
      pointer('pointerup', 1, 100, 140, 200);
      vi.advanceTimersByTime(backMs() * 2);
      expect(away()).toBe(true);
      pointer('pointercancel', 2, 160, 140, 220);
      vi.advanceTimersByTime(backMs());
      expect(away()).toBe(false);
    });

    it('stays for a tap, a double tap and a long press', () => {
      for (const at of [0, 120]) {
        pointer('pointerdown', 1, 100, 100, at);
        pointer('pointermove', 1, 103, 102, at + 10);
        pointer('pointerup', 1, 103, 102, at + 60);
        expect(away()).toBe(false);
      }
      pointer('pointerdown', 1, 100, 100, 2_000);
      vi.advanceTimersByTime(LONG_PRESS_MS);
      expect(store.startDrag).toHaveBeenCalledOnce();
      expect(away()).toBe(false);
      pointer('pointermove', 1, 140, 100, 2_600);
      expect(away()).toBe(true);
    });

    it('a finger that only stops the scroll that went on alone also starts the wait again', () => {
      const page = fixture.componentInstance as unknown as { swallowed: Set<number> };
      pointer('pointerdown', 1, 100, 100, 0);
      pointer('pointermove', 1, 130, 100, 16);
      pointer('pointerup', 1, 130, 100, 32);
      vi.advanceTimersByTime(backMs() - 1);
      // Some other finger is already one of those that only stop the scroll.
      page.swallowed.add(8);
      pointer('pointerdown', 9, 100, 100, 900);
      vi.advanceTimersByTime(backMs() * 2);
      expect(away()).toBe(true);
      pointer('pointerup', 9, 100, 100, 950);
      vi.advanceTimersByTime(backMs() * 2);
      expect(away()).toBe(true);
      pointer('pointerup', 8, 100, 100, 960);
      vi.advanceTimersByTime(backMs());
      expect(away()).toBe(false);
    });

    it('is needed by a sheet of this page, and not by the phone that types', () => {
      const page = fixture.componentInstance;
      expect(page.needsSwitch()).toBe(false);
      tapKeyboard();
      fixture.detectChanges();
      expect(page.typing()).toBe(true);
      expect(page.needsSwitch()).toBe(false);
      tapKeyboard();
      fixture.detectChanges();
      expect(page.typing()).toBe(false);
      root.querySelector<HTMLButtonElement>('.settings')!.click();
      expect(page.needsSwitch()).toBe(true);
    });
  });
});
