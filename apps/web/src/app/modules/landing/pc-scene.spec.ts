import { ComponentFixture, TestBed } from '@angular/core/testing';
import { PcScene } from './pc-scene';

const START = 'Leve o ponteiro até a pasta Fotos e toque para abrir.';
const PHOTOS_OPEN = 'Fotos aberta. Leve o ponteiro até o X para fechar.';
const MUSIC_OPEN = 'Música aberta. Leve o ponteiro até o botão de tocar.';

/** Centres of the targets, in screen units. */
const PHOTOS = [12, 15] as const;
const MUSIC = [12, 37] as const;
const CLOSE = [88, 12] as const;
const PLAY = [60, 29] as const;

async function render() {
  const fixture: ComponentFixture<PcScene> = TestBed.createComponent(PcScene);
  await fixture.whenStable();
  const element = fixture.nativeElement as HTMLElement;
  const find = <T extends Element = HTMLElement>(selector: string) =>
    element.querySelector<T & HTMLElement>(selector)!;
  const pad = find<HTMLButtonElement>('.pad');
  const capture = vi.fn();
  pad.setPointerCapture = capture;
  pad.getBoundingClientRect = () => ({ left: 10, top: 20 }) as DOMRect;

  const position = () => {
    const { style } = find('.pointer');
    return [Number(style.getPropertyValue('--x')), Number(style.getPropertyValue('--y'))];
  };
  const pointer = async (type: string, clientX = 0, clientY = 0) => {
    const event = new MouseEvent(type, { clientX, clientY, bubbles: true });
    Object.defineProperty(event, 'pointerId', { value: 7 });
    pad.dispatchEvent(event);
    await fixture.whenStable();
  };
  const click = async (detail = 0) => {
    pad.dispatchEvent(new MouseEvent('click', { detail, bubbles: true }));
    await fixture.whenStable();
  };
  const key = async (name: string) => {
    const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
    pad.dispatchEvent(event);
    await fixture.whenStable();
    return event;
  };
  /** Drags so that the pointer lands on the given spot; the screen moves half as far as the finger. */
  const moveTo = async ([x, y]: readonly [number, number]) => {
    const [fromX, fromY] = position();
    await pointer('pointerdown');
    await pointer('pointermove', (x - fromX) * 2, (y - fromY) * 2);
    await pointer('pointerup');
  };
  const clickAt = async (spot: readonly [number, number]) => {
    await moveTo(spot);
    await click();
  };
  const status = () => find('[role=status]').textContent!.trim();
  const windowTitle = () => find('.window strong').textContent!.trim();
  const isOpen = () => find('.window').classList.contains('open');
  const playPath = () => find('.spot.play path').getAttribute('d');
  const hot = () => [...element.querySelectorAll('.spot.hot')];

  return {
    fixture,
    element,
    find,
    capture,
    position,
    pointer,
    click,
    key,
    moveTo,
    clickAt,
    status,
    windowTitle,
    isOpen,
    playPath,
    hot,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('PcScene', () => {
  it('starts with the pointer on the desktop, no window and no finger', async () => {
    const scene = await render();
    expect(scene.position()).toEqual([50, 38]);
    expect(scene.isOpen()).toBe(false);
    expect(scene.element.querySelectorAll('.spot')).toHaveLength(2);
    expect(scene.hot()).toEqual([]);
    expect(scene.find('.finger').classList.contains('on')).toBe(false);
    expect(scene.status()).toBe(START);
  });

  it('moves the pointer by half of the finger travel and shows the finger on the pad', async () => {
    const scene = await render();
    await scene.pointer('pointerdown', 100, 100);
    expect(scene.capture).toHaveBeenCalledWith(7);
    await scene.pointer('pointermove', 120, 90);
    expect(scene.position()).toEqual([60, 33]);
    await scene.pointer('pointermove', 130, 90);
    expect(scene.position()).toEqual([65, 33]);
    const finger = scene.find('.finger');
    expect(finger.classList.contains('on')).toBe(true);
    expect(finger.style.getPropertyValue('--fx')).toBe('120px');
    expect(finger.style.getPropertyValue('--fy')).toBe('70px');
    expect(scene.find('.pad svg').classList.contains('away')).toBe(true);
  });

  it.each(['pointerup', 'pointercancel'])('stops following the finger after %s', async (end) => {
    const scene = await render();
    await scene.pointer('pointerdown');
    await scene.pointer('pointermove', 2, 2);
    await scene.pointer(end);
    await scene.pointer('pointermove', 40, 40);
    expect(scene.position()).toEqual([51, 39]);
    expect(scene.find('.finger').classList.contains('on')).toBe(false);
  });

  it('ignores movement without a pressed pointer', async () => {
    const scene = await render();
    await scene.pointer('pointermove', 40, 40);
    expect(scene.position()).toEqual([50, 38]);
  });

  it('keeps the pointer inside the screen', async () => {
    const scene = await render();
    await scene.moveTo([-500, -500]);
    expect(scene.position()).toEqual([1, 1]);
    await scene.moveTo([500, 500]);
    expect(scene.position()).toEqual([98, 57]);
  });

  it.each([
    ['ArrowUp', [50, 34.5]],
    ['ArrowDown', [50, 41.5]],
    ['ArrowLeft', [46.5, 38]],
    ['ArrowRight', [53.5, 38]],
  ])('steps the pointer with %s without scrolling the page', async (name, expected) => {
    const scene = await render();
    const event = await scene.key(name);
    expect(scene.position()).toEqual(expected);
    expect(event.defaultPrevented).toBe(true);
  });

  it('leaves other keys alone', async () => {
    const scene = await render();
    const event = await scene.key('Tab');
    expect(scene.position()).toEqual([50, 38]);
    expect(event.defaultPrevented).toBe(false);
  });

  it('does nothing when clicking the empty desktop', async () => {
    const scene = await render();
    await scene.click();
    expect(scene.isOpen()).toBe(false);
    expect(scene.status()).toBe(START);
  });

  it('opens the photos from their icon and closes them on the close target', async () => {
    const scene = await render();
    await scene.moveTo(PHOTOS);
    expect(scene.hot()).toEqual([scene.element.querySelectorAll('.icon')[0]]);
    await scene.click();
    expect(scene.isOpen()).toBe(true);
    expect(scene.windowTitle()).toBe('Fotos');
    expect(scene.element.querySelector('.window .photos')).not.toBeNull();
    expect(scene.element.querySelector('.spot.play')).toBeNull();
    expect(scene.status()).toBe(PHOTOS_OPEN);

    await scene.moveTo(CLOSE);
    expect(scene.hot()).toHaveLength(1);
    await scene.click();
    expect(scene.isOpen()).toBe(false);
    expect(scene.status()).toBe(START);
  });

  it('opens the music from its icon and toggles playing', async () => {
    const scene = await render();
    await scene.clickAt(MUSIC);
    expect(scene.windowTitle()).toBe('Música');
    expect(scene.status()).toBe(MUSIC_OPEN);
    const paused = scene.playPath();

    await scene.clickAt(PLAY);
    expect(scene.find('.bars').classList.contains('playing')).toBe(true);
    expect(scene.playPath()).not.toBe(paused);

    await scene.click();
    expect(scene.find('.bars').classList.contains('playing')).toBe(false);
    expect(scene.playPath()).toBe(paused);
  });

  it('stops the music when its window is closed', async () => {
    const scene = await render();
    await scene.clickAt(MUSIC);
    await scene.clickAt(PLAY);
    await scene.clickAt(CLOSE);
    await scene.clickAt(MUSIC);
    expect(scene.find('.bars').classList.contains('playing')).toBe(false);
  });

  it('switches from music to photos with the icon still on the desktop', async () => {
    const scene = await render();
    await scene.clickAt(MUSIC);
    await scene.clickAt(PHOTOS);
    expect(scene.windowTitle()).toBe('Fotos');
    expect(scene.status()).toBe(PHOTOS_OPEN);
  });

  it('clicks on a tap that barely moves, but not at the end of a drag', async () => {
    const scene = await render();
    await scene.moveTo(PHOTOS);
    await scene.click(1);
    expect(scene.isOpen()).toBe(false);

    await scene.pointer('pointerdown');
    await scene.pointer('pointermove', 2, 0);
    await scene.pointer('pointerup');
    await scene.click(1);
    expect(scene.isOpen()).toBe(true);
  });

  it('ripples on a click unless less motion was asked for', async () => {
    const scene = await render();
    const animate = vi.fn();
    scene.find('.ripple').animate = animate;
    await scene.click();
    expect(animate).toHaveBeenCalledTimes(1);

    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    await scene.click();
    expect(animate).toHaveBeenCalledTimes(1);
  });

  it('presents itself by opening and closing the photos while in view', async () => {
    let notify!: (entries: { isIntersecting: boolean }[]) => void;
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: typeof notify) {
          notify = callback;
        }
        observe = vi.fn();
        disconnect = vi.fn();
      },
    );
    const scene = await render();
    vi.useFakeTimers();
    const step = async () => {
      vi.advanceTimersByTime(800);
      scene.fixture.detectChanges();
    };
    notify([{ isIntersecting: true }]);

    await step();
    expect(scene.position()).toEqual([30, 24]);
    await step();
    expect(scene.position()).toEqual([13, 17]);
    await step();
    expect(scene.status()).toBe(PHOTOS_OPEN);
    await step();
    expect(scene.position()).toEqual([88, 12]);
    await step();
    expect(scene.status()).toBe(START);
    await step();
    expect(scene.position()).toEqual([50, 38]);
  });
});
