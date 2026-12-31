import { type ElementRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { type PcPageSwitch, watchPcSwitch } from './pc-page-switch';

function watch() {
  const away = signal(false);
  const switchAway = {
    away,
    hold: vi.fn(),
    allowMoves: vi.fn(),
    typing: vi.fn(),
    reset: vi.fn(),
    show: vi.fn(),
  };
  const view = new EventTarget();
  const doc = Object.assign(new EventTarget(), {
    visibilityState: 'visible' as DocumentVisibilityState,
    defaultView: view,
  });
  const canSend = signal(true);
  const outlet = { typing: signal(false), needsSwitch: signal(false) };
  const onScreen = signal(false);
  const screenReady = signal(true);
  const screenTyping = signal(false);
  const needsSwitch = signal(false);
  const padOn = signal(false);
  const screenLayer = signal<object | undefined>(undefined);
  const landscape = signal(false);
  const slide = signal<ElementRef<HTMLElement> | undefined>(undefined);
  const switchFocused = signal(false);
  const switchHeight = signal<number | null>(null);
  const sheet = signal(false);
  const shell = {
    switchAway,
    store: { canSend },
    doc,
    outlet,
    onScreen,
    screenReady,
    screenTyping,
    screenLayer,
    landscape,
    switchSlide: slide,
    switchFocused,
    switchHeight,
    open: [signal(false), sheet],
  } as unknown as PcPageSwitch;
  TestBed.runInInjectionContext(() => watchPcSwitch(shell));
  TestBed.tick();
  /** The image of the PC is there, with its own answers. */
  const showLayer = () => screenLayer.set({ needsSwitch, padOn });
  /** A slide that measures the given height. */
  const measure = (height: number) =>
    slide.set({
      nativeElement: { getBoundingClientRect: () => ({ height }) } as unknown as HTMLElement,
    });
  return {
    switchAway,
    doc,
    view,
    canSend,
    outlet,
    onScreen,
    screenReady,
    screenTyping,
    needsSwitch,
    padOn,
    showLayer,
    landscape,
    switchFocused,
    switchHeight,
    sheet,
    measure,
  };
}

type Kit = ReturnType<typeof watch>;

describe('watchPcSwitch', () => {
  afterEach(() => TestBed.resetTestingModule());

  it.each<[string, (kit: Kit) => void]>([
    ['the screen is not ready', (kit) => kit.screenReady.set(false)],
    ['nothing can be sent', (kit) => kit.canSend.set(false)],
    ['the phone is in landscape', (kit) => kit.landscape.set(true)],
    ['the switch has the focus', (kit) => kit.switchFocused.set(true)],
    ['a sheet of the shell is open', (kit) => kit.sheet.set(true)],
    ['the open page needs it', (kit) => kit.outlet.needsSwitch.set(true)],
  ])('holds the switch while %s', (_, change) => {
    const kit = watch();
    expect(kit.switchAway.hold).toHaveBeenLastCalledWith(false);
    change(kit);
    TestBed.tick();
    expect(kit.switchAway.hold).toHaveBeenLastCalledWith(true);
  });

  it('on the screen holds the switch until the image is there, then as the image asks', () => {
    const kit = watch();
    kit.onScreen.set(true);
    TestBed.tick();
    expect(kit.switchAway.hold).toHaveBeenLastCalledWith(true);
    kit.showLayer();
    TestBed.tick();
    expect(kit.switchAway.hold).toHaveBeenLastCalledWith(false);
    kit.needsSwitch.set(true);
    TestBed.tick();
    expect(kit.switchAway.hold).toHaveBeenLastCalledWith(true);
  });

  it('lets the fingers move the mouse outside the screen, and on it only with the touchpad on', () => {
    const kit = watch();
    expect(kit.switchAway.allowMoves).toHaveBeenLastCalledWith(true);
    kit.onScreen.set(true);
    TestBed.tick();
    expect(kit.switchAway.allowMoves).toHaveBeenLastCalledWith(false);
    kit.showLayer();
    kit.padOn.set(true);
    TestBed.tick();
    expect(kit.switchAway.allowMoves).toHaveBeenLastCalledWith(true);
    kit.padOn.set(false);
    TestBed.tick();
    expect(kit.switchAway.allowMoves).toHaveBeenLastCalledWith(false);
  });

  it('takes the typing from the tab on show', () => {
    const kit = watch();
    kit.outlet.typing.set(true);
    TestBed.tick();
    expect(kit.switchAway.typing).toHaveBeenLastCalledWith(true);
    kit.onScreen.set(true);
    TestBed.tick();
    expect(kit.switchAway.typing).toHaveBeenLastCalledWith(false);
    kit.screenTyping.set(true);
    TestBed.tick();
    expect(kit.switchAway.typing).toHaveBeenLastCalledWith(true);
  });

  it('resets when the tab changes, and only then', () => {
    const kit = watch();
    expect(kit.switchAway.reset).toHaveBeenCalledTimes(1);
    kit.sheet.set(true);
    TestBed.tick();
    expect(kit.switchAway.reset).toHaveBeenCalledTimes(1);
    kit.onScreen.set(true);
    TestBed.tick();
    expect(kit.switchAway.reset).toHaveBeenCalledTimes(2);
  });

  it('measures the switch only while it is away, and keeps the height when there is none', () => {
    const kit = watch();
    kit.measure(48);
    TestBed.tick();
    expect(kit.switchHeight()).toBeNull();
    kit.switchAway.away.set(true);
    TestBed.tick();
    expect(kit.switchHeight()).toBe(48);
    kit.measure(0);
    TestBed.tick();
    expect(kit.switchHeight()).toBe(48);
  });

  it('shows the switch when the page is hidden, not when it becomes visible', () => {
    const kit = watch();
    kit.doc.dispatchEvent(new Event('visibilitychange'));
    expect(kit.switchAway.show).not.toHaveBeenCalled();
    kit.doc.visibilityState = 'hidden';
    kit.doc.dispatchEvent(new Event('visibilitychange'));
    expect(kit.switchAway.show).toHaveBeenCalledTimes(1);
    kit.view.dispatchEvent(new Event('pagehide'));
    expect(kit.switchAway.show).toHaveBeenCalledTimes(2);
  });

  it('on destroy stops listening and resets', () => {
    const kit = watch();
    kit.switchAway.reset.mockClear();
    TestBed.resetTestingModule();
    expect(kit.switchAway.reset).toHaveBeenCalledTimes(1);
    kit.doc.visibilityState = 'hidden';
    kit.doc.dispatchEvent(new Event('visibilitychange'));
    kit.view.dispatchEvent(new Event('pagehide'));
    expect(kit.switchAway.show).not.toHaveBeenCalled();
  });
});
