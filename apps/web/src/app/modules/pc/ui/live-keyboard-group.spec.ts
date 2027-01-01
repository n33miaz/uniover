import { TestBed } from '@angular/core/testing';
import { PcStore } from '../data/pc-store';
import { createFakePcStore } from '../pc-test-kit';
import { PcLiveKeyboard } from './live-keyboard';

describe('PcLiveKeyboard: the line follows the area it floats over', () => {
  /** A `ResizeObserver` the test fires by hand. */
  class FakeResizeObserver {
    static live = new Set<FakeResizeObserver>();
    readonly targets: Element[] = [];
    constructor(private readonly callback: () => void) {}
    observe(target: Element) {
      this.targets.push(target);
      FakeResizeObserver.live.add(this);
    }
    disconnect() {
      FakeResizeObserver.live.delete(this);
    }
    static resized() {
      for (const observer of FakeResizeObserver.live) observer.callback();
    }
  }

  const windowKeys = ['innerHeight', 'visualViewport'] as const;
  let originals: (PropertyDescriptor | undefined)[];
  let fixture: ReturnType<typeof TestBed.createComponent<PcLiveKeyboard>>;
  let area: HTMLElement;
  let areaBottom: number;
  let viewport: EventTarget & { height: number; offsetTop: number };

  const setWindow = (height: number) =>
    Object.defineProperty(window, 'innerHeight', { value: height, configurable: true });
  const covered = () =>
    fixture.nativeElement.querySelector('.keys-back').style.getPropertyValue('--covered');
  const create = (floating: boolean) => {
    fixture = TestBed.createComponent(PcLiveKeyboard);
    fixture.componentRef.setInput('floating', floating);
    fixture.componentRef.setInput('keysArrow', true);
    fixture.detectChanges();
    const field = fixture.nativeElement.querySelector('textarea');
    Object.defineProperty(field, 'offsetParent', { get: () => area });
    fixture.componentInstance.open();
    fixture.detectChanges();
  };

  beforeEach(() => {
    originals = windowKeys.map((key) => Object.getOwnPropertyDescriptor(window, key));
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    FakeResizeObserver.live.clear();
    viewport = Object.assign(new EventTarget(), { height: 740, offsetTop: 0 });
    Object.defineProperty(window, 'visualViewport', { value: viewport, configurable: true });
    setWindow(740);
    areaBottom = 732;
    area = document.createElement('div');
    area.getBoundingClientRect = () => ({ bottom: areaBottom }) as DOMRect;
    TestBed.configureTestingModule({
      providers: [{ provide: PcStore, useValue: createFakePcStore() }],
    });
  });

  afterEach(() => {
    fixture.destroy();
    vi.unstubAllGlobals();
    windowKeys.forEach((key, index) => {
      const original = originals[index];
      if (original) Object.defineProperty(window, key, original);
      else Reflect.deleteProperty(window, key);
    });
  });

  it('is measured again when the area takes its new height, with no key typed (the window shrinks)', () => {
    create(true);
    setWindow(420);
    viewport.height = 420;
    viewport.dispatchEvent(new Event('resize'));
    fixture.detectChanges();
    // The page takes its new height only in the next frame: until then the area runs under the keyboard.
    expect(covered()).toBe('312px');
    areaBottom = 412;
    FakeResizeObserver.resized();
    // Already on the page: the browser paints right after this.
    expect(covered()).toBe('0px');
  });

  it('still counts what the keyboard covers of an area that did not shrink enough (the window stays tall)', () => {
    create(true);
    viewport.height = 420;
    viewport.dispatchEvent(new Event('resize'));
    fixture.detectChanges();
    expect(covered()).toBe('312px');
    areaBottom = 500;
    FakeResizeObserver.resized();
    expect(covered()).toBe('80px');
  });

  it('watches the area only while typing over it, and stops with the component', () => {
    create(true);
    expect([...FakeResizeObserver.live].flatMap(({ targets }) => targets)).toEqual([area]);
    fixture.componentInstance.close();
    fixture.detectChanges();
    expect(FakeResizeObserver.live.size).toBe(0);
    fixture.componentInstance.open();
    fixture.detectChanges();
    expect(FakeResizeObserver.live.size).toBe(1);
    fixture.destroy();
    expect(FakeResizeObserver.live.size).toBe(0);
  });

  it('watches nothing on the Mouse, where the line is a row of the page', () => {
    create(false);
    expect(FakeResizeObserver.live.size).toBe(0);
  });
});
