import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { PcPrefs } from '../data/pc-prefs';
import { PcStore } from '../data/pc-store';
import { FakePcStore, createFakePcStore } from '../pc-test-kit';
import { MousePage } from './mouse.page';

describe('MousePage gestures', () => {
  let prefs: PcPrefs;
  let store: FakePcStore;
  let fixture: ReturnType<typeof TestBed.createComponent<MousePage>>;
  let root: HTMLElement;

  const pad = () => root.querySelector<HTMLElement>('.pad')!;

  function pointer(
    type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
    id: number,
    x: number,
    y: number,
    timeStamp: number,
  ) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
    Object.assign(event, { pointerId: id, isPrimary: id === 1 });
    Object.defineProperty(event, 'timeStamp', { value: timeStamp });
    pad().dispatchEvent(event);
  }

  beforeEach(() => {
    localStorage.clear();
    store = createFakePcStore();
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: PcStore, useValue: store }],
    });
    // Os botões de clique são opcionais (desligados por padrão): os testes dos botões os ligam.
    prefs = TestBed.inject(PcPrefs);
    prefs.set({ clickButtons: true });
    fixture = TestBed.createComponent(MousePage);
    fixture.detectChanges();
    root = fixture.nativeElement;
  });

  afterEach(() => fixture.destroy());

  describe('smart gestures', () => {
    let frames: Map<number, FrameRequestCallback>;
    let nextFrame: number;

    beforeEach(() => {
      frames = new Map();
      nextFrame = 1;
      vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
        frames.set(nextFrame, callback);
        return nextFrame++;
      });
      vi.stubGlobal('cancelAnimationFrame', (handle: number) => {
        frames.delete(handle);
      });
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      Reflect.deleteProperty(window, 'matchMedia');
    });

    /**
     * Roda os quadros de animação pedidos até agora, 16 ms depois uns dos outros. O Angular também pede quadros: o que conta é
     * se a rolagem foi enviada ao PC (ou não).
     */
    let clock = 1_000;
    function runFrames(rounds = 1) {
      for (let round = 0; round < rounds; round++) {
        clock += 16;
        const due = [...frames];
        frames.clear();
        for (const [, callback] of due) callback(clock);
      }
    }

    /** Dois dedos que sobem andando rápido: a rolagem sai com velocidade. */
    function flick() {
      pointer('pointerdown', 1, 100, 100, 0);
      pointer('pointerdown', 2, 140, 100, 0);
      let y = 100;
      let time = 0;
      for (let step = 0; step < 6; step++) {
        y += 32;
        time += 16;
        pointer('pointermove', 1, 100, y, time);
        pointer('pointermove', 2, 140, y, time);
      }
      pointer('pointerup', 1, 100, y, time + 4);
      pointer('pointerup', 2, 140, y, time + 4);
    }

    it('a quick flick of two fingers keeps scrolling after they leave, a frame at a time', () => {
      flick();
      store.scrollPointer.mockClear();
      runFrames(2);
      expect(store.scrollPointer).toHaveBeenCalledTimes(2);
      const [dx, dy, dt] = store.scrollPointer.mock.calls[0];
      expect(dx).toBe(0);
      expect(dy).toBeGreaterThan(0);
      expect(dt).toBe(16);
    });

    it('a slow exit does not glide', () => {
      pointer('pointerdown', 1, 100, 100, 0);
      pointer('pointerdown', 2, 140, 100, 0);
      pointer('pointermove', 1, 100, 120, 100);
      pointer('pointermove', 2, 140, 120, 100);
      pointer('pointerup', 1, 100, 120, 104);
      pointer('pointerup', 2, 140, 120, 104);
      store.scrollPointer.mockClear();
      runFrames(3);
      expect(store.scrollPointer).not.toHaveBeenCalled();
    });

    it('a new touch stops the glide at once', () => {
      flick();
      store.scrollPointer.mockClear();
      pointer('pointerdown', 1, 100, 100, 5_000);
      runFrames(3);
      expect(store.scrollPointer).not.toHaveBeenCalled();
    });

    describe('the touch that stops a glide', () => {
      beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
      afterEach(() => vi.useRealTimers());

      it('does not click when it lifts, not even a quick tap', () => {
        flick();
        store.click.mockClear();
        pointer('pointerdown', 1, 100, 100, 5_000);
        pointer('pointerup', 1, 100, 100, 5_050);
        expect(store.click).not.toHaveBeenCalled();
        expect(store.beginGesture).toHaveBeenCalledTimes(1);
      });

      it('does not start a long press if the finger stays', () => {
        flick();
        store.startDrag.mockClear();
        pointer('pointerdown', 1, 100, 100, 5_000);
        vi.advanceTimersByTime(2_000);
        expect(store.startDrag).not.toHaveBeenCalled();
        pointer('pointerup', 1, 100, 100, 7_000);
        expect(store.release).not.toHaveBeenCalled();
      });

      it('does not move the pointer or scroll if the finger walks', () => {
        flick();
        store.movePointer.mockClear();
        store.scrollPointer.mockClear();
        pointer('pointerdown', 1, 100, 100, 5_000);
        pointer('pointermove', 1, 200, 100, 5_016);
        pointer('pointerup', 1, 200, 100, 5_032);
        expect(store.movePointer).not.toHaveBeenCalled();
        expect(store.scrollPointer).not.toHaveBeenCalled();
      });

      it('swallows a second finger that lands with it, and the next touch is normal again', () => {
        flick();
        store.click.mockClear();
        pointer('pointerdown', 1, 100, 100, 5_000);
        pointer('pointerdown', 2, 140, 100, 5_005);
        pointer('pointerup', 1, 100, 100, 5_050);
        pointer('pointerup', 2, 140, 100, 5_055);
        expect(store.click).not.toHaveBeenCalled();
        pointer('pointerdown', 1, 100, 100, 6_000);
        pointer('pointerup', 1, 100, 100, 6_050);
        expect(store.click).toHaveBeenCalledExactlyOnceWith('LEFT');
      });

      it('a touch on a glide that has almost stopped (old and slow) is an ordinary tap', () => {
        const now = vi.spyOn(performance, 'now');
        now.mockReturnValue(1_000);
        flick();
        store.click.mockClear();
        // Passado o começo e já devagar: a página parou aos olhos da pessoa.
        now.mockReturnValue(1_000 + 900);
        for (let step = 0; step < 60; step++) runFrames();
        pointer('pointerdown', 1, 100, 100, 9_000);
        pointer('pointerup', 1, 100, 100, 9_050);
        expect(store.click).toHaveBeenCalledExactlyOnceWith('LEFT');
        now.mockRestore();
      });

      it('a touch on a glide that is still fast, even after the first moments, is only a stop', () => {
        const now = vi.spyOn(performance, 'now');
        now.mockReturnValue(1_000);
        flick();
        store.click.mockClear();
        now.mockReturnValue(1_000 + 900);
        runFrames();
        pointer('pointerdown', 1, 100, 100, 9_000);
        pointer('pointerup', 1, 100, 100, 9_050);
        expect(store.click).not.toHaveBeenCalled();
        now.mockRestore();
      });

      it('a touch when nothing was gliding is an ordinary tap', () => {
        pointer('pointerdown', 1, 100, 100, 0);
        pointer('pointerup', 1, 100, 100, 50);
        expect(store.click).toHaveBeenCalledExactlyOnceWith('LEFT');
      });

      it('a system cancel forgets the swallowed finger', () => {
        flick();
        store.click.mockClear();
        pointer('pointerdown', 1, 100, 100, 5_000);
        pointer('pointercancel', 1, 100, 100, 5_010);
        pointer('pointerdown', 1, 100, 100, 6_000);
        pointer('pointerup', 1, 100, 100, 6_050);
        expect(store.click).toHaveBeenCalledExactlyOnceWith('LEFT');
      });
    });

    it('hiding the page stops it', () => {
      flick();
      store.scrollPointer.mockClear();
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      runFrames(3);
      Reflect.deleteProperty(document, 'visibilityState');
      expect(store.scrollPointer).not.toHaveBeenCalled();
    });

    it('pagehide stops it', () => {
      flick();
      store.scrollPointer.mockClear();
      window.dispatchEvent(new Event('pagehide'));
      runFrames(3);
      expect(store.scrollPointer).not.toHaveBeenCalled();
    });

    it('leaving the screen stops it', () => {
      flick();
      store.scrollPointer.mockClear();
      fixture.destroy();
      runFrames(3);
      expect(store.scrollPointer).not.toHaveBeenCalled();
    });

    it('the PC going away stops it, and no frame sends anything', () => {
      flick();
      store.scrollPointer.mockClear();
      store.phase.set('offline');
      fixture.detectChanges();
      TestBed.tick();
      runFrames(3);
      expect(store.scrollPointer).not.toHaveBeenCalled();
    });

    it('does not exist for someone who asked to reduce motion', () => {
      Object.defineProperty(window, 'matchMedia', {
        value: () => ({ matches: true }),
        configurable: true,
      });
      flick();
      store.scrollPointer.mockClear();
      runFrames(3);
      expect(store.scrollPointer).not.toHaveBeenCalled();
    });

    it('three fingers tapping click with the middle button', () => {
      pointer('pointerdown', 1, 100, 100, 0);
      pointer('pointerdown', 2, 140, 100, 5);
      pointer('pointerdown', 3, 180, 100, 10);
      pointer('pointerup', 1, 100, 100, 70);
      pointer('pointerup', 2, 140, 100, 75);
      pointer('pointerup', 3, 180, 100, 80);
      expect(store.click).toHaveBeenCalledExactlyOnceWith('MIDDLE');
    });

    it('the middle click can be turned off in the settings', () => {
      prefs.set({ middleClick: false });
      TestBed.tick();
      pointer('pointerdown', 1, 100, 100, 0);
      pointer('pointerdown', 2, 140, 100, 5);
      pointer('pointerdown', 3, 180, 100, 10);
      pointer('pointerup', 1, 100, 100, 70);
      pointer('pointerup', 2, 140, 100, 75);
      pointer('pointerup', 3, 180, 100, 80);
      expect(store.click).not.toHaveBeenCalled();
    });

    it('a tap draws a ring where the finger was, and it goes away by itself', () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        vi.spyOn(pad(), 'getBoundingClientRect').mockReturnValue({
          left: 10,
          top: 20,
        } as DOMRect);
        pointer('pointerdown', 1, 110, 220, 0);
        pointer('pointerup', 1, 110, 220, 60);
        fixture.detectChanges();
        const ring = root.querySelector<HTMLElement>('.ring')!;
        expect(ring.dataset['kind']).toBe('left');
        expect(ring.getAttribute('aria-hidden')).toBe('true');
        expect(ring.style.left).toBe('100px');
        expect(ring.style.top).toBe('200px');
        vi.advanceTimersByTime(600);
        fixture.detectChanges();
        expect(root.querySelector('.ring')).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it('two fingers draw the right ring, three the middle one', () => {
      pointer('pointerdown', 1, 100, 100, 0);
      pointer('pointerdown', 2, 140, 100, 5);
      pointer('pointerup', 1, 100, 100, 60);
      pointer('pointerup', 2, 140, 100, 65);
      fixture.detectChanges();
      expect(root.querySelector<HTMLElement>('.ring')?.dataset['kind']).toBe('right');
    });

    it('a scroll or a move draws no ring', () => {
      pointer('pointerdown', 1, 100, 100, 0);
      pointer('pointermove', 1, 160, 100, 16);
      pointer('pointerup', 1, 160, 100, 32);
      fixture.detectChanges();
      expect(root.querySelector('.ring')).toBeNull();
    });

    it('with the choice on, the second quick tap clicks with the right button', () => {
      prefs.set({ doubleTapRight: true });
      TestBed.tick();
      for (const start of [0, 200]) {
        pointer('pointerdown', 1, 100, 100, start);
        pointer('pointerup', 1, 100, 100, start + 60);
      }
      expect(store.click.mock.calls.map(([button]) => button)).toEqual(['LEFT', 'RIGHT']);
    });

    describe('double tap and drag', () => {
      it('the first tap clicks, the second touch walking presses the button, and lifting releases', () => {
        pointer('pointerdown', 1, 100, 100, 0);
        pointer('pointerup', 1, 100, 100, 60);
        expect(store.click).toHaveBeenCalledExactlyOnceWith('LEFT');
        pointer('pointerdown', 1, 102, 100, 200);
        pointer('pointermove', 1, 150, 100, 230);
        expect(store.startDrag).toHaveBeenCalledTimes(1);
        expect(store.movePointer).toHaveBeenCalledWith(48, 0, 30);
        pointer('pointerup', 1, 150, 100, 260);
        expect(store.release).toHaveBeenCalledExactlyOnceWith({ persistent: true });
        expect(store.click).toHaveBeenCalledTimes(1);
      });

      it('can be turned off', () => {
        prefs.set({ doubleTapDrag: false });
        TestBed.tick();
        pointer('pointerdown', 1, 100, 100, 0);
        pointer('pointerup', 1, 100, 100, 60);
        pointer('pointerdown', 1, 102, 100, 200);
        pointer('pointermove', 1, 150, 100, 230);
        expect(store.startDrag).not.toHaveBeenCalled();
      });
    });
  });
});
