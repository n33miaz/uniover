import { TestBed } from '@angular/core/testing';
import { PcStore } from '../data/pc-store';
import { PX_PER_VOLUME_STEP } from '../input/volume-drag';
import { FAILURE, FakePcStore, createFakePcStore } from '../pc-test-kit';
import { PcVolume } from './volume';

describe('PcVolume buttons (the repeat while held)', () => {
  let store: FakePcStore;
  let fixture: ReturnType<typeof TestBed.createComponent<PcVolume>>;
  let root: HTMLElement;

  const button = (label: string) =>
    root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  function fire(label: string, type: string) {
    const event = new MouseEvent(type, { bubbles: true, button: 0 });
    Object.assign(event, { pointerType: 'touch' });
    button(label).dispatchEvent(event);
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    store = createFakePcStore();
    TestBed.configureTestingModule({ providers: [{ provide: PcStore, useValue: store }] });
    fixture = TestBed.createComponent(PcVolume);
    fixture.detectChanges();
    root = fixture.nativeElement;
  });

  afterEach(() => {
    fixture.destroy();
    vi.useRealTimers();
  });

  /** Segurado por um tempo: o toque mais duas repetições. */
  async function holdAWhile() {
    fire('Aumentar o volume', 'pointerdown');
    await vi.advanceTimersByTimeAsync(420 + 190 * 2);
    return store.sendMedia.mock.calls.length;
  }

  it('stops when the pointer capture is lost', async () => {
    const sent = await holdAWhile();
    expect(sent).toBeGreaterThanOrEqual(3);
    fire('Aumentar o volume', 'lostpointercapture');
    await vi.advanceTimersByTimeAsync(190 * 5);
    expect(store.sendMedia).toHaveBeenCalledTimes(sent);
  });

  it('stops when the page is hidden (pagehide) and when it goes to the background', async () => {
    let sent = await holdAWhile();
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(190 * 5);
    expect(store.sendMedia).toHaveBeenCalledTimes(sent);
    store.sendMedia.mockClear();
    sent = await holdAWhile();
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(190 * 5);
      expect(store.sendMedia).toHaveBeenCalledTimes(sent);
    } finally {
      hidden.mockRestore();
    }
  });

  it('stops when the PC drops and sends no step while it is away, even from a timer already running', async () => {
    const sent = await holdAWhile();
    store.phase.set('offline');
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(190 * 5);
    expect(store.sendMedia).toHaveBeenCalledTimes(sent);
  });

  it('leaves no repeat behind when the component goes away with the finger down', async () => {
    const sent = await holdAWhile();
    fixture.destroy();
    await vi.advanceTimersByTimeAsync(190 * 5);
    expect(store.sendMedia).toHaveBeenCalledTimes(sent);
  });
});

describe('PcVolume strip', () => {
  let store: FakePcStore;
  let fixture: ReturnType<typeof TestBed.createComponent<PcVolume>>;
  let strip: HTMLElement;

  const flush = async () => {
    for (let round = 0; round < 8; round++) await Promise.resolve();
  };
  function fire(
    type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
    x: number,
    pointerId = 1,
  ) {
    const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: x });
    Object.assign(event, { pointerId, pointerType: 'touch' });
    strip.dispatchEvent(event);
  }
  const requests = () => store.sendMedia.mock.calls.map(([action, steps]) => [action, steps ?? 1]);

  beforeEach(() => {
    store = createFakePcStore();
    TestBed.configureTestingModule({ providers: [{ provide: PcStore, useValue: store }] });
    fixture = TestBed.createComponent(PcVolume);
    fixture.detectChanges();
    strip = fixture.nativeElement.querySelector('.strip');
    // O desenho do arrasto precisa só de uma largura; o captura de ponteiro não existe no ambiente de teste.
    strip.setPointerCapture = () => undefined;
    strip.getBoundingClientRect = () => ({ width: 200 }) as DOMRect;
  });

  afterEach(() => fixture.destroy());

  it('dragging right raises the volume in steps, in the rhythm of the finger, one request at a time', async () => {
    let answer!: () => void;
    store.sendMedia.mockImplementationOnce(
      () => new Promise((resolve) => (answer = () => resolve(null))),
    );
    fire('pointerdown', 100);
    fire('pointermove', 100 + PX_PER_VOLUME_STEP * 3);
    expect(requests()).toEqual([['VOLUME_UP', 3]]);
    // O primeiro pedido ainda não voltou: o que o dedo anda depois espera, junto, para sair em um pedido só.
    fire('pointermove', 100 + PX_PER_VOLUME_STEP * 5);
    fire('pointermove', 100 + PX_PER_VOLUME_STEP * 6);
    expect(requests()).toHaveLength(1);
    answer();
    await flush();
    expect(requests()).toEqual([
      ['VOLUME_UP', 3],
      ['VOLUME_UP', 3],
    ]);
  });

  it('dragging left lowers it, and a request never carries more than ten steps', async () => {
    fire('pointerdown', 300);
    fire('pointermove', 300 - PX_PER_VOLUME_STEP * 25);
    await flush();
    expect(requests()).toEqual([
      ['VOLUME_DOWN', 10],
      ['VOLUME_DOWN', 10],
      ['VOLUME_DOWN', 5],
    ]);
  });

  it('a touch that does not move sends nothing, and lifting the finger sends no more than what was walked', async () => {
    fire('pointerdown', 100);
    fire('pointerup', 100);
    await flush();
    expect(store.sendMedia).not.toHaveBeenCalled();
    fire('pointerdown', 100);
    fire('pointermove', 100 + PX_PER_VOLUME_STEP * 2);
    fire('pointerup', 100 + PX_PER_VOLUME_STEP * 2);
    fire('pointermove', 400); // depois de soltar, o dedo não manda mais nada
    await flush();
    expect(requests()).toEqual([['VOLUME_UP', 2]]);
  });

  it('the word follows the finger inside the strip and goes back to the middle when it lets go', () => {
    const word = fixture.nativeElement.querySelector('.value') as HTMLElement;
    expect(word.textContent).toBe('Volume');
    fire('pointerdown', 100);
    fire('pointermove', 130);
    fixture.detectChanges();
    expect(strip.classList.contains('dragging')).toBe(true);
    expect(word.style.transform).not.toBe('translateX(0px)');
    fire('pointerup', 130);
    fixture.detectChanges();
    expect(strip.classList.contains('dragging')).toBe(false);
    expect(word.style.transform).toBe('translateX(0px)');
  });

  it('a second finger or a cancelled touch cannot leave the drag half open', async () => {
    fire('pointerdown', 100, 1);
    fire('pointerdown', 150, 2);
    fire('pointermove', 100 + PX_PER_VOLUME_STEP * 4, 2);
    expect(store.sendMedia).not.toHaveBeenCalled();
    fire('pointercancel', 100, 1);
    fire('pointermove', 100 + PX_PER_VOLUME_STEP * 4, 1);
    await flush();
    expect(store.sendMedia).not.toHaveBeenCalled();
  });

  it('a failed request drops the rest of the drag instead of moving the volume blindly', async () => {
    store.sendMedia.mockResolvedValueOnce(FAILURE);
    fire('pointerdown', 100);
    fire('pointermove', 100 + PX_PER_VOLUME_STEP * 3);
    fire('pointermove', 100 + PX_PER_VOLUME_STEP * 8);
    await flush();
    expect(requests()).toEqual([['VOLUME_UP', 3]]);
  });

  it('what was still waiting when the finger let go goes out only up to ten steps', async () => {
    let answer!: () => void;
    store.sendMedia.mockImplementationOnce(
      () => new Promise((resolve) => (answer = () => resolve(null))),
    );
    fire('pointerdown', 100);
    fire('pointermove', 100 + PX_PER_VOLUME_STEP);
    fire('pointermove', 100 + PX_PER_VOLUME_STEP * 40);
    fire('pointerup', 100 + PX_PER_VOLUME_STEP * 40);
    answer();
    await flush();
    expect(requests()).toEqual([
      ['VOLUME_UP', 1],
      ['VOLUME_UP', 10],
    ]);
  });

  it('without pointer capture the drag ends when the finger leaves the strip', async () => {
    strip.setPointerCapture = () => {
      throw new DOMException('gone', 'NotFoundError');
    };
    fire('pointerdown', 100);
    fire('pointermove', 100 + PX_PER_VOLUME_STEP * 2);
    expect(requests()).toEqual([['VOLUME_UP', 2]]);
    strip.dispatchEvent(Object.assign(new MouseEvent('pointerleave'), { pointerId: 1 }));
    fixture.detectChanges();
    expect(strip.classList.contains('dragging')).toBe(false);
    fire('pointermove', 100 + PX_PER_VOLUME_STEP * 9);
    await flush();
    expect(requests()).toEqual([['VOLUME_UP', 2]]);
  });

  it('without pointer capture the drag also ends when the finger goes up anywhere in the window', async () => {
    strip.setPointerCapture = () => {
      throw new DOMException('gone', 'NotFoundError');
    };
    fire('pointerdown', 100);
    window.dispatchEvent(Object.assign(new MouseEvent('pointerup'), { pointerId: 1 }));
    fixture.detectChanges();
    expect(strip.classList.contains('dragging')).toBe(false);
    fire('pointermove', 100 + PX_PER_VOLUME_STEP * 4);
    await flush();
    expect(store.sendMedia).not.toHaveBeenCalled();
  });

  it('with capture the finger leaving the strip does not end the drag', async () => {
    fire('pointerdown', 100);
    strip.dispatchEvent(Object.assign(new MouseEvent('pointerleave'), { pointerId: 1 }));
    fixture.detectChanges();
    expect(strip.classList.contains('dragging')).toBe(true);
    fire('pointermove', 100 + PX_PER_VOLUME_STEP * 2);
    expect(requests()).toEqual([['VOLUME_UP', 2]]);
  });

  it('hiding the page or going to the background drops the drag in progress', async () => {
    fire('pointerdown', 100);
    window.dispatchEvent(new Event('pagehide'));
    fixture.detectChanges();
    expect(strip.classList.contains('dragging')).toBe(false);
    fire('pointermove', 100 + PX_PER_VOLUME_STEP * 4);
    await flush();
    expect(store.sendMedia).not.toHaveBeenCalled();
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      fire('pointerdown', 100, 2);
      document.dispatchEvent(new Event('visibilitychange'));
      fire('pointermove', 100 + PX_PER_VOLUME_STEP * 4, 2);
      await flush();
      expect(store.sendMedia).not.toHaveBeenCalled();
    } finally {
      hidden.mockRestore();
    }
  });

  it('the PC dropping in the middle of a drag ends it', async () => {
    fire('pointerdown', 100);
    store.phase.set('offline');
    fixture.detectChanges();
    expect(strip.classList.contains('dragging')).toBe(false);
    fire('pointermove', 100 + PX_PER_VOLUME_STEP * 4);
    await flush();
    expect(store.sendMedia).not.toHaveBeenCalled();
  });

  it('does nothing while the PC is not connected', async () => {
    store.phase.set('offline');
    fixture.detectChanges();
    fire('pointerdown', 100);
    fire('pointermove', 100 + PX_PER_VOLUME_STEP * 3);
    await flush();
    expect(store.sendMedia).not.toHaveBeenCalled();
    expect(strip.classList.contains('off')).toBe(true);
  });

  it('is hidden from the screen reader (the buttons are the way for the keyboard)', () => {
    expect(strip.getAttribute('aria-hidden')).toBe('true');
    expect(strip.hasAttribute('tabindex')).toBe(false);
  });
});

describe('PcVolume with the level of the PC', () => {
  let store: FakePcStore;
  let fixture: ReturnType<typeof TestBed.createComponent<PcVolume>>;
  let root: HTMLElement;

  const bar = () => root.querySelector<HTMLElement>('.bar')!;
  const value = () => root.querySelector('.value')?.textContent;
  const range = () => root.querySelector<HTMLInputElement>('input[type="range"]');
  const mute = () => root.querySelector<HTMLButtonElement>('button[aria-label="Mudo"]')!;
  const levels = () => store.setVolume.mock.calls.map(([change]) => change);
  function fire(type: string, x: number) {
    const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: x });
    Object.assign(event, { pointerId: 1, pointerType: 'touch' });
    root.querySelector('.strip')!.dispatchEvent(event);
  }

  beforeEach(() => {
    store = createFakePcStore();
    store.capabilities.set(['pc.volume.v1']);
    store.volume.set({ level: 37, muted: false });
    TestBed.configureTestingModule({ providers: [{ provide: PcStore, useValue: store }] });
    fixture = TestBed.createComponent(PcVolume);
    fixture.detectChanges();
    root = fixture.nativeElement;
    // A barra vai de 100 a 300 px.
    bar().getBoundingClientRect = () => ({ left: 100, width: 200 }) as DOMRect;
  });

  afterEach(() => fixture.destroy());

  it('fills up to the level and says it, and the keyboard and the screen reader have a slider', () => {
    expect(bar().style.getPropertyValue('--level')).toBe('0.37');
    expect(value()).toBe('37%');
    expect(range()!.value).toBe('37');
    expect(range()!.getAttribute('aria-label')).toBe('Volume');
    expect(range()!.getAttribute('aria-valuetext')).toBe('37%');
    range()!.value = '62';
    range()!.dispatchEvent(new Event('input', { bubbles: true }));
    expect(levels()).toEqual([{ level: 62 }]);
  });

  it.each([
    ['no reading yet', ['pc.volume.v1']],
    ['a PC that does not tell the volume', []],
  ])('shows no level with %s, and the drag is made of steps', (_, capabilities) => {
    store.capabilities.set(capabilities);
    store.volume.set(null);
    fixture.detectChanges();
    expect(value()).toBe('Volume');
    expect(range()).toBeNull();
    expect(bar().style.getPropertyValue('--level')).toBe('');
    fire('pointerdown', 150);
    fire('pointermove', 150 + PX_PER_VOLUME_STEP * 2);
    expect(store.sendMedia).toHaveBeenCalledExactlyOnceWith('VOLUME_UP', 2);
    expect(store.setVolume).not.toHaveBeenCalled();
  });

  it('dragging asks for the level under the finger, from 0 to 100, and never for steps', () => {
    fire('pointerdown', 180);
    expect(levels()).toEqual([]);
    fire('pointermove', 200);
    fire('pointermove', 400);
    fire('pointermove', 20);
    fire('pointerup', 20);
    fire('pointermove', 220);
    expect(levels()).toEqual([{ level: 50 }, { level: 100 }, { level: 0 }]);
    expect(store.sendMedia).not.toHaveBeenCalled();
  });

  it('a tap asks for the level at that point', () => {
    fire('pointerdown', 250);
    fire('pointerup', 250);
    expect(levels()).toEqual([{ level: 75 }]);
  });

  it('a touch that turns into scrolling the page changes nothing', () => {
    fire('pointerdown', 250);
    fire('pointermove', 252);
    fire('pointercancel', 252);
    expect(levels()).toEqual([]);
  });

  it('does not ask again for the level the PC already has', () => {
    fire('pointerdown', 200);
    fire('pointermove', 174);
    expect(levels()).toEqual([]);
  });

  it('a drag that began in steps stays in steps when the first reading arrives', () => {
    store.volume.set(null);
    fixture.detectChanges();
    fire('pointerdown', 150);
    store.volume.set({ level: 10, muted: false });
    fixture.detectChanges();
    fire('pointermove', 150 + PX_PER_VOLUME_STEP);
    expect(store.sendMedia).toHaveBeenCalledExactlyOnceWith('VOLUME_UP', 1);
    expect(store.setVolume).not.toHaveBeenCalled();
  });

  it('the buttons still send the volume keys, and mute the mute key', () => {
    root.querySelector<HTMLButtonElement>('button[aria-label="Aumentar o volume"]')!.click();
    root.querySelector<HTMLButtonElement>('button[aria-label="Diminuir o volume"]')!.click();
    mute().click();
    expect(store.sendMedia.mock.calls.map(([action]) => action)).toEqual([
      'VOLUME_UP',
      'VOLUME_DOWN',
      'MUTE',
    ]);
  });

  it('draws the speaker as the PC told it, and what the key does when it told nothing', () => {
    const drawing = () => mute().querySelector('path')!.getAttribute('d');
    const withSound = drawing();
    store.volume.set({ level: 20, muted: true });
    fixture.detectChanges();
    const crossed = drawing();
    expect(crossed).not.toBe(withSound);
    store.volume.set(null);
    fixture.detectChanges();
    expect(drawing()).toBe(crossed);
  });

  it('shows the mute only as the PC told it', () => {
    expect(mute().getAttribute('aria-pressed')).toBe('false');
    store.volume.set({ level: 20, muted: true });
    fixture.detectChanges();
    expect(mute().getAttribute('aria-pressed')).toBe('true');
    expect(value()).toBe('20% · mudo');
    store.volume.set(null);
    fixture.detectChanges();
    expect(mute().hasAttribute('aria-pressed')).toBe(false);
  });
});
