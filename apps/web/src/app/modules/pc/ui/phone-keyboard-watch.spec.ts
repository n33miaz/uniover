import {
  KEYS_AFTER_KEYBOARD_MS,
  PhoneKeyboardWatch,
  type PhoneKeyboardHost,
} from './phone-keyboard-watch';

class FakeViewport extends EventTarget {
  height = 800;
  offsetTop = 0;

  resizeTo(height: number): void {
    this.height = height;
    this.dispatchEvent(new Event('resize'));
  }
}

class FakeWindow extends EventTarget {
  innerWidth = 400;
  innerHeight = 800;

  constructor(public visualViewport: FakeViewport | null) {
    super();
  }

  resize(width: number, height: number): void {
    this.innerWidth = width;
    this.innerHeight = height;
    this.dispatchEvent(new Event('resize'));
  }

  rotate(): void {
    this.dispatchEvent(new Event('orientationchange'));
  }
}

function setup({ viewport = true, view = true } = {}) {
  const visual = new FakeViewport();
  const win = new FakeWindow(viewport ? visual : null);
  const doc = { defaultView: view ? win : null } as unknown as Document;
  const state = { typing: true, floating: true, bottom: 700 as number | null };
  const closedBySystem = vi.fn();
  const host: PhoneKeyboardHost = {
    typing: () => state.typing,
    floating: () => state.floating,
    field: () =>
      ({
        offsetParent:
          state.bottom === null
            ? null
            : { getBoundingClientRect: () => ({ bottom: state.bottom }) },
      }) as unknown as HTMLElement,
    closedBySystem,
  };
  const watch = new PhoneKeyboardWatch(doc, host);
  return { watch, visual, win, state, closedBySystem };
}

function started() {
  const context = setup();
  context.watch.start();
  return context;
}

describe('PhoneKeyboardWatch', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => vi.useRealTimers());

  describe('keyboard closed by the system', () => {
    it('takes the height at start as the full one', () => {
      const { watch } = started();
      expect(watch.fullHeight).toBe(800);
    });

    it('follows the window height while not typing', () => {
      const { watch, visual, state, closedBySystem } = started();
      state.typing = false;
      visual.resizeTo(500);
      expect(watch.fullHeight).toBe(500);
      expect(closedBySystem).not.toHaveBeenCalled();
    });

    it('reports the return to nearly full size after the window shrank, once', () => {
      const { watch, visual, closedBySystem } = started();
      visual.resizeTo(679);
      expect(closedBySystem).not.toHaveBeenCalled();
      visual.resizeTo(719);
      expect(closedBySystem).not.toHaveBeenCalled();
      visual.resizeTo(720);
      expect(closedBySystem).toHaveBeenCalledTimes(1);
      expect(watch.fullHeight).toBe(720);
      visual.resizeTo(720);
      expect(closedBySystem).toHaveBeenCalledTimes(1);
    });

    it('ignores a shrink of up to 120 px', () => {
      const { watch, visual, closedBySystem } = started();
      visual.resizeTo(680);
      visual.resizeTo(800);
      expect(closedBySystem).not.toHaveBeenCalled();
      expect(watch.fullHeight).toBe(800);
    });

    it('reports a growth of more than 120 px over a base left low', () => {
      const { watch, visual, closedBySystem } = started();
      visual.resizeTo(920);
      expect(closedBySystem).not.toHaveBeenCalled();
      visual.resizeTo(921);
      expect(closedBySystem).toHaveBeenCalledTimes(1);
      expect(watch.fullHeight).toBe(921);
    });

    it('forgets an earlier shrink when the keyboard mode turns on again', () => {
      const { watch, visual, closedBySystem } = started();
      visual.resizeTo(500);
      watch.opened();
      visual.resizeTo(800);
      expect(closedBySystem).not.toHaveBeenCalled();
    });
  });

  describe('turning the phone', () => {
    it('measures the base again only when the width changes', () => {
      const { watch, visual, win, state } = started();
      state.typing = false;
      visual.height = 350;
      win.resize(400, 350);
      expect(watch.fullHeight).toBe(800);
      win.resize(800, 350);
      expect(watch.fullHeight).toBe(350);
    });

    it('takes the larger reported height while typing and drops the earlier shrink', () => {
      const { watch, visual, win, closedBySystem } = started();
      visual.resizeTo(500);
      visual.height = 200;
      win.resize(800, 390);
      expect(watch.fullHeight).toBe(390);
      visual.resizeTo(390);
      expect(closedBySystem).not.toHaveBeenCalled();
    });

    it('measures once, 350 ms after the last orientation change', () => {
      const { watch, visual, win, state } = started();
      state.typing = false;
      visual.height = 350;
      win.rotate();
      vi.advanceTimersByTime(200);
      win.rotate();
      vi.advanceTimersByTime(349);
      expect(watch.fullHeight).toBe(800);
      vi.advanceTimersByTime(1);
      expect(watch.fullHeight).toBe(350);
    });

    it('uses the window height on a browser without a visual viewport', () => {
      const { watch, win, state } = setup({ viewport: false });
      state.typing = false;
      watch.start();
      expect(watch.fullHeight).toBe(0);
      win.resize(800, 390);
      expect(watch.fullHeight).toBe(390);
    });
  });

  describe('covered area', () => {
    it('is how far the area goes below the visible part, rounded up', () => {
      const { watch, visual, state } = started();
      state.bottom = 700.2;
      visual.resizeTo(500);
      expect(watch.covered()).toBe(201);
    });

    it('follows the scroll of the visible part and never goes negative', () => {
      const { watch, visual } = started();
      visual.resizeTo(500);
      expect(watch.covered()).toBe(200);
      visual.offsetTop = 250;
      visual.dispatchEvent(new Event('scroll'));
      expect(watch.covered()).toBe(0);
    });

    it('is zero when the field has no positioned area', () => {
      const { watch, visual, state } = started();
      visual.resizeTo(500);
      state.bottom = null;
      watch.measureCovered();
      expect(watch.covered()).toBe(0);
    });

    it.each(['typing', 'floating'] as const)('keeps the last value while %s is off', (flag) => {
      const { watch, visual, state } = started();
      visual.resizeTo(500);
      state[flag] = false;
      visual.resizeTo(400);
      expect(watch.covered()).toBe(200);
    });
  });

  describe('waiting for the keyboard to leave', () => {
    it.each([
      ['the window is already near full size', {}],
      ['there is no visual viewport', { viewport: false }],
      ['there is no window', { view: false }],
    ])('calls back at once when %s', (_, options) => {
      const { watch } = setup(options);
      const gone = vi.fn();
      watch.whenGone(880, gone);
      expect(gone).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('calls back once when the window grows back near full size', () => {
      const { watch, visual } = setup();
      const gone = vi.fn();
      visual.height = 500;
      watch.whenGone(800, gone);
      visual.resizeTo(719);
      expect(gone).not.toHaveBeenCalled();
      visual.resizeTo(720);
      visual.resizeTo(800);
      vi.advanceTimersByTime(KEYS_AFTER_KEYBOARD_MS);
      expect(gone).toHaveBeenCalledTimes(1);
    });

    it('calls back after a while on a phone that never says so, once', () => {
      const { watch, visual } = setup();
      const gone = vi.fn();
      visual.height = 500;
      watch.whenGone(800, gone);
      vi.advanceTimersByTime(KEYS_AFTER_KEYBOARD_MS - 1);
      expect(gone).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      visual.resizeTo(800);
      expect(gone).toHaveBeenCalledTimes(1);
    });

    it('drops the previous wait when a new one starts', () => {
      const { watch, visual } = setup();
      const first = vi.fn();
      const second = vi.fn();
      visual.height = 500;
      watch.whenGone(800, first);
      watch.whenGone(800, second);
      visual.resizeTo(800);
      vi.advanceTimersByTime(KEYS_AFTER_KEYBOARD_MS);
      expect(first).not.toHaveBeenCalled();
      expect(second).toHaveBeenCalledTimes(1);
    });

    it.each(['cancelWait', 'stop'] as const)('never calls back after %s', (method) => {
      const { watch, visual } = setup();
      const gone = vi.fn();
      visual.height = 500;
      watch.whenGone(800, gone);
      watch[method]();
      visual.resizeTo(800);
      vi.advanceTimersByTime(KEYS_AFTER_KEYBOARD_MS);
      expect(gone).not.toHaveBeenCalled();
    });
  });

  describe('stopping', () => {
    it('stops listening and drops a pending rotation measure', () => {
      const { watch, visual, win, closedBySystem } = started();
      visual.resizeTo(500);
      win.rotate();
      watch.stop();
      visual.resizeTo(800);
      visual.offsetTop = 100;
      visual.dispatchEvent(new Event('scroll'));
      win.resize(800, 390);
      win.rotate();
      vi.advanceTimersByTime(350);
      expect(closedBySystem).not.toHaveBeenCalled();
      expect(watch.covered()).toBe(200);
      expect(watch.fullHeight).toBe(800);
    });

    it('is harmless before start and when repeated', () => {
      const { watch } = setup();
      expect(() => {
        watch.stop();
        watch.start();
        watch.stop();
        watch.stop();
      }).not.toThrow();
    });
  });
});
