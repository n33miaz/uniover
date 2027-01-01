import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { UnsavedWork } from '../../../core/pwa/unsaved-work';
import { TvPrefs } from '../data/tv-prefs';
import { TvStore } from '../data/tv-store';
import { TouchpadSurface } from './touchpad-surface';

describe('TouchpadSurface', () => {
  const canSend = signal(true);
  const inFlightKeys = signal(0);
  const sendKey = vi.fn<(key: string) => Promise<boolean>>();
  let root: HTMLElement;
  let fixture: ReturnType<typeof TestBed.createComponent<TouchpadSurface>>;

  const pad = () => root.querySelector<HTMLElement>('.pad')!;
  const flush = () => vi.advanceTimersByTimeAsync(0);
  const keys = () => sendKey.mock.calls.map(([key]) => key);

  function pointer(
    type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel' | 'lostpointercapture',
    x: number,
    y: number,
    timeStamp: number,
    pointerId = 1,
    isPrimary = pointerId === 1,
  ) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
    Object.assign(event, { pointerId, isPrimary });
    Object.defineProperty(event, 'timeStamp', { value: timeStamp });
    pad().dispatchEvent(event);
  }

  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    canSend.set(true);
    inFlightKeys.set(0);
    sendKey.mockReset().mockResolvedValue(true);
    TestBed.configureTestingModule({
      providers: [{ provide: TvStore, useValue: { canSend, inFlightKeys, sendKey } }],
    });
    fixture = TestBed.createComponent(TouchpadSurface);
    fixture.detectChanges();
    root = fixture.nativeElement;
    // A captura só existe para ponteiro real: com o sintético o navegador lança.
    pad().setPointerCapture = () => undefined;
  });

  afterEach(() => {
    fixture.destroy();
    vi.useRealTimers();
    localStorage.clear();
  });

  it('explains itself to a screen reader and points to the Buttons mode', () => {
    expect(pad().getAttribute('aria-labelledby')).toBe('pad-help');
    const help = root.querySelector('#pad-help')!.textContent ?? '';
    expect(help).toContain('Touchpad');
    expect(help).toContain('modo Botões');
  });

  it('a second finger on the pad sends no arrow and does not end the first', async () => {
    pointer('pointerdown', 100, 100, 0);
    pointer('pointerdown', 200, 100, 10, 2);
    pointer('pointermove', 200, 101, 20, 2);
    pointer('pointerup', 200, 101, 30, 2);
    pointer('lostpointercapture', 200, 101, 30, 2);
    pointer('pointerdown', 200, 100, 40, 3);
    pointer('pointercancel', 200, 100, 50, 3);
    await flush();
    expect(keys()).toEqual([]);

    pointer('pointermove', 140, 100, 60);
    await flush();
    expect(keys()).toEqual(['RIGHT']);
  });

  it('another primary pointer does not take over the gesture in progress', async () => {
    pointer('pointerdown', 100, 100, 0);
    pointer('pointerdown', 200, 100, 10, 2, true);
    pointer('pointermove', 140, 100, 20);
    await flush();
    expect(keys()).toEqual(['RIGHT']);
  });

  it('a quick still tap sends OK', async () => {
    pointer('pointerdown', 100, 100, 1_000);
    pointer('pointerup', 100, 100, 1_120);
    await flush();
    expect(keys()).toEqual(['OK']);
  });

  it('a long touch sends nothing', async () => {
    pointer('pointerdown', 100, 100, 1_000);
    pointer('pointerup', 100, 100, 1_450);
    await flush();
    expect(keys()).toEqual([]);
  });

  it('a slide sends the arrow once and never an OK', async () => {
    pointer('pointerdown', 100, 100, 1_000);
    pointer('pointermove', 140, 102, 1_050);
    pointer('pointerup', 140, 102, 1_100);
    await flush();
    expect(keys()).toEqual(['RIGHT']);
  });

  it('holding the finger displaced repeats the arrow at the interval and stops on release', async () => {
    pointer('pointerdown', 100, 100, 0);
    pointer('pointermove', 100, 60, 10);
    await flush();
    expect(keys()).toEqual(['UP']);
    await vi.advanceTimersByTimeAsync(250);
    expect(keys()).toEqual(['UP', 'UP']);
    await vi.advanceTimersByTimeAsync(500);
    expect(keys()).toHaveLength(4);

    pointer('pointerup', 100, 60, 900);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(keys()).toHaveLength(4);
  });

  it('stops repeating when the finger comes back to the middle', async () => {
    pointer('pointerdown', 100, 100, 0);
    pointer('pointermove', 60, 100, 10);
    await flush();
    pointer('pointermove', 98, 100, 20);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(keys()).toEqual(['LEFT']);
  });

  it('a cancelled touch sends nothing', async () => {
    pointer('pointerdown', 100, 100, 0);
    pointer('pointercancel', 100, 100, 10);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(keys()).toEqual([]);
  });

  describe('sensitivity chosen in Personalizar', () => {
    const slide = async (dx: number) => {
      pointer('pointerdown', 100, 100, 0);
      pointer('pointermove', 100 + dx, 100, 10);
      pointer('pointerup', 100 + dx, 100, 300);
      await flush();
    };

    it('normal asks for about 24 px to count as an arrow', async () => {
      await slide(20);
      expect(keys()).toEqual([]);
      await slide(28);
      expect(keys()).toEqual(['RIGHT']);
    });

    it('fast turns a short slide into an arrow, slow needs a longer one', async () => {
      TestBed.inject(TvPrefs).set({ padSpeed: 'fast' });
      await slide(20);
      expect(keys()).toEqual(['RIGHT']);

      sendKey.mockClear();
      TestBed.inject(TvPrefs).set({ padSpeed: 'slow' });
      await slide(28);
      expect(keys()).toEqual([]);
      await slide(40);
      expect(keys()).toEqual(['RIGHT']);
    });

    it('takes effect at once, with the same screen, and a still tap is an OK in every sensitivity', async () => {
      for (const padSpeed of ['slow', 'normal', 'fast'] as const) {
        sendKey.mockClear();
        TestBed.inject(TvPrefs).set({ padSpeed });
        pointer('pointerdown', 100, 100, 0);
        pointer('pointerup', 100, 100, 100);
        await flush();
        expect(keys()).toEqual(['OK']);
      }
    });
  });

  it('works from the keyboard: Enter and Space are OK, the arrows are the arrows', async () => {
    const press = (key: string) =>
      pad().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    press('Enter');
    press(' ');
    press('ArrowLeft');
    press('ArrowDown');
    await flush();
    expect(keys()).toEqual(['OK', 'OK', 'LEFT', 'DOWN']);
  });

  it('does nothing while the remote cannot send, and looks disabled', async () => {
    canSend.set(false);
    fixture.detectChanges();
    expect(pad().classList.contains('disabled')).toBe(true);
    pointer('pointerdown', 100, 100, 0);
    pointer('pointerup', 100, 100, 50);
    await flush();
    expect(keys()).toEqual([]);
  });

  it('stops the repetition when the screen goes away', async () => {
    pointer('pointerdown', 100, 100, 0);
    pointer('pointermove', 140, 100, 10);
    await flush();
    fixture.destroy();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(keys()).toEqual(['RIGHT']);
  });

  describe('a new version of the app', () => {
    const waits = () => TestBed.inject(UnsavedWork).reasons().includes('live');

    beforeEach(() => vi.useFakeTimers());

    it('waits while the finger is down, however long the key repeats', async () => {
      expect(waits()).toBe(false);
      pointer('pointerdown', 10, 10, 0);
      expect(waits()).toBe(true);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(waits()).toBe(true);
    });

    it.each(['pointerup', 'pointercancel', 'lostpointercapture'] as const)(
      'is let go on %s',
      (end) => {
        pointer('pointerdown', 10, 10, 0);
        expect(waits()).toBe(true);
        pointer(end, 10, 10, 900);
        expect(waits()).toBe(false);
      },
    );

    it('is let go when the component is destroyed', () => {
      pointer('pointerdown', 10, 10, 0);
      expect(waits()).toBe(true);
      fixture.destroy();
      expect(waits()).toBe(false);
    });

    it('is let go when the page is hidden', () => {
      for (const hide of [
        () => window.dispatchEvent(new Event('pagehide')),
        () => {
          vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
          document.dispatchEvent(new Event('visibilitychange'));
        },
      ]) {
        pointer('pointerdown', 10, 10, 0);
        expect(waits()).toBe(true);
        hide();
        expect(waits()).toBe(false);
        pointer('pointerup', 10, 10, 900);
      }
      vi.restoreAllMocks();
    });

    it('does not wait forever for a press that never ends', async () => {
      pointer('pointerdown', 10, 10, 0);
      await vi.advanceTimersByTimeAsync(59_000);
      expect(waits()).toBe(true);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(waits()).toBe(false);
    });
  });
});
