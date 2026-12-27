import {
  MIN_FIT_HEIGHT,
  MIN_TYPING_FIT_HEIGHT,
  availableHeight,
  belowVisibleArea,
  watchAvailableHeight,
  type ViewportWatch,
} from './viewport-fit';

describe('availableHeight', () => {
  const base = { viewportHeight: 664, keyboardInset: 0, top: 80, tabsHeight: 57, bottomGap: 0 };

  it('is what is left between where the screen starts and the tab bar', () => {
    expect(availableHeight(base)).toBe(527);
  });

  it('shrinks by the update notice that pushes the page down', () => {
    expect(availableHeight({ ...base, top: 80 + 60 })).toBe(467);
  });

  it('shrinks by the virtual keyboard that covers the window', () => {
    expect(availableHeight({ ...base, keyboardInset: 200 })).toBe(327);
  });

  it('never goes under the floor (landscape with the keyboard open)', () => {
    expect(availableHeight({ ...base, viewportHeight: 300, keyboardInset: 200 })).toBe(
      MIN_FIT_HEIGHT,
    );
  });

  it('goes down to the typing floor when asked (only the echo and the action bar)', () => {
    expect(
      availableHeight({
        ...base,
        viewportHeight: 300,
        keyboardInset: 200,
        minHeight: MIN_TYPING_FIT_HEIGHT,
      }),
    ).toBe(MIN_TYPING_FIT_HEIGHT);
  });

  it('leaves the breathing room the page keeps under the screen', () => {
    expect(availableHeight({ ...base, bottomGap: 16 })).toBe(511);
  });

  it('drops the fraction so the screen never pokes under the tab bar', () => {
    expect(availableHeight({ ...base, top: 80.7 })).toBe(526);
  });
});

describe('watchAvailableHeight', () => {
  afterEach(() => vi.restoreAllMocks());

  it('measures at once, again when the window resizes (one per frame), and stops listening', () => {
    const host = document.createElement('div');
    document.body.append(host);
    host.getBoundingClientRect = () => ({ top: 100 }) as DOMRect;
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    const heights: number[] = [];
    const tabs: number[] = [];
    const watch = watchAvailableHeight(document, host, (height, tabsHeight) => {
      heights.push(height);
      tabs.push(tabsHeight);
    });
    expect(heights).toHaveLength(1);
    expect(heights[0]).toBeGreaterThanOrEqual(MIN_FIT_HEIGHT);
    // O segundo número é a altura medida da barra de abas (0 sem barra na página).
    expect(tabs).toEqual([0]);

    window.dispatchEvent(new Event('resize'));
    window.dispatchEvent(new Event('resize'));
    expect(frames).toHaveLength(1);
    frames[0](0);
    expect(heights).toHaveLength(2);

    watch.remeasure();
    expect(heights).toHaveLength(3);

    watch.stop();
    window.dispatchEvent(new Event('resize'));
    expect(frames).toHaveLength(1);
    host.remove();
  });

  it('never hands the page a NaN when the window reports sizes that are not numbers', () => {
    // É o estado deixado por um spec que redefina e apague `innerHeight` no window compartilhado (`npm test`
    // roda sem isolamento). A conta não pode propagar isso: o resultado cai no piso da medida.
    const innerHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight');
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: undefined });
    const host = document.createElement('div');
    document.body.append(host);
    host.getBoundingClientRect = () => ({}) as DOMRect;
    let watch: ViewportWatch | undefined;
    try {
      const heights: number[] = [];
      const tabs: number[] = [];
      watch = watchAvailableHeight(document, host, (height, tabsHeight) => {
        heights.push(height);
        tabs.push(tabsHeight);
      });
      expect(heights).toEqual([MIN_FIT_HEIGHT]);
      expect(tabs).toEqual([0]);
    } finally {
      // O watcher tem que parar antes de limpar o host: se a asserção falhar, os listeners
      // de resize/orientationchange/visualViewport ficariam no window compartilhado.
      watch?.stop();
      // O window é compartilhado entre os arquivos (sem isolamento): o descritor volta mesmo se a asserção falhar.
      host.remove();
      if (innerHeight) Object.defineProperty(window, 'innerHeight', innerHeight);
      else Reflect.deleteProperty(window, 'innerHeight');
    }
  });

  describe('with the parts of the page around the screen', () => {
    let host: HTMLElement;
    let main: HTMLElement;
    let frames: FrameRequestCallback[];
    let measures: [height: number, tabsHeight: number][];
    let watch: ViewportWatch | undefined;

    const start = () => {
      watch = watchAvailableHeight(document, host, (...measure) => measures.push(measure));
    };

    beforeEach(() => {
      main = document.createElement('main');
      host = document.createElement('div');
      host.getBoundingClientRect = () => ({ top: 100 }) as DOMRect;
      main.append(host);
      document.body.append(main);
      frames = [];
      measures = [];
      vi.stubGlobal('innerHeight', 664);
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) =>
        frames.push(callback),
      );
    });

    afterEach(() => {
      watch?.stop();
      watch = undefined;
      main.remove();
      document.documentElement.style.removeProperty('--kb-inset');
      vi.unstubAllGlobals();
    });

    it('ends above the tab bar and the bottom padding of the page', () => {
      const tabs = document.createElement('app-tab-bar');
      Object.defineProperty(tabs, 'offsetHeight', { value: 57 });
      main.append(tabs);
      main.style.paddingBottom = '16px';
      host.style.marginBottom = '8px';
      start();
      expect(measures).toEqual([[664 - 100 - 57 - 16 - 8, 57]]);
    });

    it('ends above the virtual keyboard the page reports', () => {
      document.documentElement.style.setProperty('--kb-inset', '200px');
      start();
      expect(measures).toEqual([[664 - 100 - 200, 0]]);
    });

    it('while typing follows the visible area, down to the typing floor', () => {
      const viewport = Object.assign(new EventTarget(), { height: 328, offsetTop: 0 });
      vi.stubGlobal('visualViewport', viewport);
      // No modo teclado vale a parte visível, não o que a página informa.
      document.documentElement.style.setProperty('--kb-inset', '50px');
      host.innerHTML = '<div data-typing></div>';
      start();
      expect(measures.at(-1)).toEqual([328 - 100, 0]);

      viewport.offsetTop = 271;
      viewport.dispatchEvent(new Event('scroll'));
      frames[0](0);
      expect(measures.at(-1)).toEqual([328 + 271 - 100, 0]);

      Object.assign(viewport, { height: 200, offsetTop: 0 });
      watch?.remeasure();
      expect(measures.at(-1)).toEqual([MIN_TYPING_FIT_HEIGHT, 0]);
    });

    it('stop cancels the measure that was waiting for the next frame', () => {
      const cancel = vi.spyOn(window, 'cancelAnimationFrame').mockReturnValue(undefined);
      start();
      window.dispatchEvent(new Event('resize'));
      expect(frames).toHaveLength(1);
      watch?.stop();
      expect(cancel).toHaveBeenCalledExactlyOnceWith(1);
    });

    it('measures nothing in a document without a window', () => {
      const apply = vi.fn();
      const detached = document.implementation.createHTMLDocument();
      const idle = watchAvailableHeight(detached, detached.body, apply);
      idle.remeasure();
      idle.stop();
      expect(apply).not.toHaveBeenCalled();
    });
  });
});

describe('belowVisibleArea', () => {
  const fakeWindow = (
    innerHeight: number,
    viewport: { height: number; offsetTop: number } | null,
  ) => ({ innerHeight, visualViewport: viewport }) as unknown as Window;

  it('is what the keyboard covers when the window does not shrink (iPhone)', () => {
    expect(belowVisibleArea(fakeWindow(664, { height: 328, offsetTop: 0 }))).toBe(336);
  });

  it('counts what is left under the visible area after it scrolls to the field, even when small', () => {
    expect(belowVisibleArea(fakeWindow(664, { height: 328, offsetTop: 271 }))).toBe(65);
  });

  it('is zero when the window already shrinks (Android) or there is no visual viewport', () => {
    expect(belowVisibleArea(fakeWindow(460, { height: 460, offsetTop: 0 }))).toBe(0);
    expect(belowVisibleArea(fakeWindow(460, null))).toBe(0);
  });

  it('is zero when the numbers never arrive (a window left without a size)', () => {
    const broken = {
      innerHeight: undefined,
      visualViewport: { height: undefined, offsetTop: undefined },
    } as unknown as Window;
    expect(belowVisibleArea(broken)).toBe(0);
  });

  it('starts the visible area at the top when an old viewport reports no offsetTop', () => {
    const oldViewport = { innerHeight: 664, visualViewport: { height: 328 } } as unknown as Window;
    expect(belowVisibleArea(oldViewport)).toBe(336);
  });
});
