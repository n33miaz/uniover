import { DirectChannel } from '../../../core/direct/direct-channel';
import type { PcStore } from '../data/pc-store';
import type { PcScreenAccess } from '../data/screen-access';
import type { ScreenFrameView } from '../data/screen-connection-state';
import { DEFAULT_SCREEN_TOUCH } from '../data/screen-touch';
import { ScreenInput } from './screen-input';
import type { PcSwitchAway } from './switch-away';
import { vi } from 'vitest';

export const CHANNEL_TEXT = 'precisa do canal direto';
export const STALE_TEXT = 'Os monitores do PC mudaram';
export const ELEVATED_TEXT = 'janela de administrador';
export const FAILED_TEXT = 'O toque não chegou ao PC';

/** The image at rest is 200x100, drawn at (10, 20) of the window. */
const LEFT = 10;
const TOP = 20;

interface Box {
  clientWidth: number;
  clientHeight: number;
  offsetLeft?: number;
  offsetTop?: number;
  clientLeft?: number;
  clientTop?: number;
}

export function element(box: Box): HTMLElement {
  return {
    offsetLeft: 0,
    offsetTop: 0,
    clientLeft: 0,
    clientTop: 0,
    ...box,
    getBoundingClientRect: () => ({ left: LEFT, top: TOP }),
  } as unknown as HTMLElement;
}

export function setup() {
  const state = {
    touch: true,
    hasFrame: true,
    ready: true,
    accepts: true,
    renewed: false,
    control: 'control-1' as string | null,
    stage: element({ clientWidth: 200, clientHeight: 100 }) as HTMLElement | undefined,
    frame: undefined as HTMLElement | undefined,
    painted: {
      monitor: { id: 2, width: 1920, height: 1080 },
      layout: 7,
    } as unknown as ScreenFrameView | null,
  };
  const store = {
    movePointer: vi.fn(),
    scrollPointer: vi.fn(),
    click: vi.fn(),
    startDrag: vi.fn(),
    release: vi.fn(),
    dragging: vi.fn(() => false),
    beginGesture: vi.fn(),
    endGesture: vi.fn(),
  };
  const direct = {
    accepts: vi.fn(() => state.accepts),
    command: vi.fn<(type: string, body: Record<string, unknown>) => Promise<void>>(() =>
      Promise.resolve(),
    ),
    sendAbsolute: vi.fn(),
    pcSessionId: vi.fn(() => state.control),
  };
  const switchAway = { touched: vi.fn(), released: vi.fn(), moved: vi.fn() };
  const renewal = vi.fn(() => Promise.resolve(state.renewed));
  const watchRenewal = vi.fn(() => renewal);
  const sent = vi.fn();
  const input = new ScreenInput({
    access: { touch: () => state.touch } as unknown as PcScreenAccess,
    store: store as unknown as PcStore,
    direct: direct as unknown as DirectChannel,
    stage: () => state.stage,
    frame: () => state.frame,
    hasFrame: () => state.hasFrame,
    touchReady: () => state.ready,
    painted: () => state.painted,
    watchRenewal,
    switchAway: switchAway as unknown as PcSwitchAway,
    sent,
  });

  /** `x` and `y` are measured from the top left corner of the image at rest. */
  const event = (x: number, y: number, id: number | undefined = 1) => ({
    pointerId: id,
    clientX: x + LEFT,
    clientY: y + TOP,
    timeStamp: Date.now(),
    preventDefault: vi.fn(),
    currentTarget: null as unknown,
  });
  const asPointer = (value: unknown) => value as PointerEvent;
  const down = (x: number, y: number, id = 1) => input.onDown(asPointer(event(x, y, id)));
  const move = (x: number, y: number, id = 1) => input.onMove(asPointer(event(x, y, id)));
  const up = (x: number, y: number, id = 1) => input.onUp(asPointer(event(x, y, id)));
  const tap = (x: number, y: number) => {
    down(x, y);
    up(x, y);
  };
  /** A tap, sent after the wait for a second one, with its answer already heard. */
  const sendTap = async (x = 50, y = 25) => {
    tap(x, y);
    await vi.advanceTimersByTimeAsync(DEFAULT_SCREEN_TOUCH.doubleTapMs);
  };
  /** Opens two fingers from 80 px apart to 160 px, around the middle of the image: zoom 2. */
  const pinchOpen = () => {
    down(60, 50, 1);
    down(140, 50, 2);
    move(20, 50, 1);
    move(180, 50, 2);
  };
  const lift = () => {
    up(0, 0, 1);
    up(0, 0, 2);
  };

  return {
    state,
    store,
    direct,
    switchAway,
    sent,
    watchRenewal,
    renewal,
    input,
    event,
    asPointer,
    down,
    move,
    up,
    tap,
    sendTap,
    pinchOpen,
    lift,
  };
}

