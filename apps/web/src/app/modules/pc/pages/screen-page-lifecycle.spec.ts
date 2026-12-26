import { DestroyRef, signal, type ElementRef, type Signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PcChoice } from '../../../core/direct/pc-choice';
import { UnsavedWork } from '../../../core/pwa/unsaved-work';
import type { PcPrefs } from '../data/pc-prefs';
import type { ScreenInput } from '../input/screen-input';
import {
  QUIET_RETRY_MS,
  ScreenConnectionState,
  type ScreenLink,
  type ScreenPhase,
} from '../data/screen-connection-state';
import type { PcScreenProbeLease } from '../data/screen-probe-lease';
import type { ScreenPageApproval } from './screen-page-approval';
import type { ScreenPageBackground } from './screen-page-background';
import type { ScreenPageChrome } from './screen-page-chrome';
import type { ScreenPageLink } from './screen-page-link';
import type { ScreenPageLoading } from './screen-page-loading';
import type { ScreenPageLockedRetry } from './screen-page-locked-retry';
import type { ScreenPageReconnect } from './screen-page-reconnect';
import type { ScreenPageZoomBadge } from './screen-page-zoom-badge';
import { watchScreenLifecycle, type ScreenLifecycleSources } from './screen-page-lifecycle';

interface Conditions {
  warm?: boolean;
  canOpen?: boolean;
  active?: boolean;
  phase?: ScreenPhase;
  visible?: boolean;
  leaving?: boolean;
  channelRefused?: boolean;
  probing?: boolean;
  hasFrame?: boolean;
  autoResume?: boolean;
}

/** A minimal document: an event target only, no DOM. */
function documentMock(): Document {
  const release = vi.fn(() => Promise.resolve());
  const request = vi.fn(() => Promise.resolve({ release, addEventListener: vi.fn() }));
  const view = Object.assign(new EventTarget(), { navigator: { wakeLock: { request } } });
  return Object.assign(new EventTarget(), {
    visibilityState: 'visible',
    defaultView: view,
  }) as unknown as Document;
}

function setup(conditions: Conditions = {}) {
  const doc = documentMock();
  const leavePc: (() => void)[] = [];
  const forgetPc = vi.fn();
  const state = new ScreenConnectionState();
  state.phase.set(conditions.phase ?? 'idle');
  state.hasFrame.set(conditions.hasFrame ?? false);
  state.autoResume.set(conditions.autoResume ?? false);
  const accountId = signal('account-1');
  const warm = signal(conditions.warm ?? false);
  const active = signal(conditions.active ?? true);
  const canOpen = signal(conditions.canOpen ?? true);
  const keepAwake = signal(true);
  const probing = signal(conditions.probing ?? false);
  const visible = signal(conditions.visible ?? true);
  const leaving = signal(conditions.leaving ?? false);
  const channelRefused = signal(conditions.channelRefused ?? false);
  const stage = signal<ElementRef<HTMLElement> | undefined>(undefined);
  const frame = signal<ElementRef<HTMLElement> | undefined>(undefined);
  const notice = signal<null>(null);
  const loop = { restart: vi.fn() };
  state.link = { loop } as unknown as ScreenLink;

  const sources: ScreenLifecycleSources = {
    doc,
    state,
    accountId,
    stage,
    frame,
    warm,
    active,
    canOpen,
    prefs: { keepAwake } as unknown as PcPrefs,
    probeLease: { probing } as unknown as PcScreenProbeLease,
    screenInput: { notice, syncStage: vi.fn() } as unknown as ScreenInput,
    approval: { reset: vi.fn() } as unknown as ScreenPageApproval,
    chrome: {
      leaveFullscreen: vi.fn(),
      syncFullscreenChange: vi.fn(),
    } as unknown as ScreenPageChrome,
    lockedRetry: { cancel: vi.fn(), resume: vi.fn() } as unknown as ScreenPageLockedRetry,
    reconnection: {
      watch: vi.fn(),
      cancel: vi.fn(),
      hurry: vi.fn(),
    } as unknown as ScreenPageReconnect,
    background: {
      watch: vi.fn(),
      visible,
      leaving,
      destroy: vi.fn(),
    } as unknown as ScreenPageBackground,
    linkLife: { watch: vi.fn() } as unknown as ScreenPageLink,
    loadingLight: { watchPatience: vi.fn(), destroy: vi.fn() } as unknown as ScreenPageLoading,
    pinchZoom: { watchPinch: vi.fn(), destroy: vi.fn() } as unknown as ScreenPageZoomBadge,
    channelRefused,
    retryChannel: vi.fn(),
    open: vi.fn(),
    stop: vi.fn(),
    close: vi.fn(),
    hideLayer: vi.fn(),
  };
  const destroyRefs: (() => void)[] = [];
  const destroyRef = {
    onDestroy: vi.fn((callback: () => void) => {
      destroyRefs.push(callback);
    }),
  } as unknown as DestroyRef;
  TestBed.configureTestingModule({
    providers: [
      { provide: DestroyRef, useValue: destroyRef },
      {
        provide: PcChoice,
        useValue: {
          onLeave: (listener: () => void) => {
            leavePc.push(listener);
            return forgetPc;
          },
        },
      },
    ],
  });
  TestBed.runInInjectionContext(() => watchScreenLifecycle(sources));
  TestBed.tick();
  const view = sources.doc.defaultView!;
  const wakeLock = (
    doc.defaultView!.navigator as unknown as {
      wakeLock: { request: ReturnType<typeof vi.fn> };
    }
  ).wakeLock;
  return {
    state,
    accountId,
    warm,
    active,
    canOpen,
    keepAwake,
    probing,
    visible,
    leaving,
    channelRefused,
    stage,
    frame,
    notice,
    sources,
    leavePc,
    forgetPc,
    wakeRequest: wakeLock.request,
    destroy: () => destroyRefs.forEach((run) => run()),
    view: doc.defaultView!,
  };
}

describe('watchScreenLifecycle', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  describe('live session unsaved work', () => {
    it('counts a live session with a frame as unsaved work', () => {
      setup({ phase: 'live', hasFrame: true });
      const unsaved = TestBed.inject(UnsavedWork);
      expect(unsaved.reasons()).toContain('live');
      expect(unsaved.isInUse()).toBe(true);
      expect(unsaved.needsConfirmation()).toBe(false);
    });

    it('does not count an idle page', () => {
      setup();
      const unsaved = TestBed.inject(UnsavedWork);
      expect(unsaved.reasons()).not.toContain('live');
      expect(unsaved.isInUse()).toBe(false);
    });

    it('stops counting when the session ends', () => {
      const { state } = setup({ phase: 'live', hasFrame: true });
      const unsaved = TestBed.inject(UnsavedWork);
      expect(unsaved.reasons()).toContain('live');
      state.phase.set('idle');
      expect(unsaved.reasons()).not.toContain('live');
    });
  });

  describe('another account takes over the device', () => {
    it('cancels what is underway, closes and resets the page', () => {
      const { accountId, state, sources, notice } = setup();
      const { lockedRetry, reconnection, chrome, approval, screenInput } = sources;
      screenInput.notice.set('stale' as never);
      state.failure.set('direct-lost');
      state.viewState.set('locked');
      accountId.set('account-2');
      TestBed.tick();
      expect(lockedRetry.cancel).toHaveBeenCalledOnce();
      expect(reconnection.cancel).toHaveBeenCalledOnce();
      expect(sources.close).toHaveBeenCalledOnce();
      expect(chrome.leaveFullscreen).toHaveBeenCalledOnce();
      expect(state.phase()).toBe('idle');
      expect(state.viewState()).toBe('ok');
      expect(state.failure()).toBeNull();
      expect(notice()).toBeNull();
      expect(approval.reset).toHaveBeenCalledOnce();
    });

    it('ignores the same account', () => {
      const { accountId, sources } = setup();
      const { lockedRetry, chrome } = sources;
      accountId.set('account-1');
      TestBed.tick();
      expect(lockedRetry.cancel).not.toHaveBeenCalled();
      expect(sources.close).not.toHaveBeenCalled();
      expect(chrome.leaveFullscreen).not.toHaveBeenCalled();
    });
  });

  describe('latency probe of another PC', () => {
    it('stops the screen while the probe holds the PC', () => {
      const { probing, sources } = setup();
      probing.set(true);
      TestBed.tick();
      expect(sources.stop).toHaveBeenCalledOnce();
      probing.set(false);
      TestBed.tick();
      expect(sources.stop).toHaveBeenCalledOnce();
    });
  });

  describe('warm screen opening by itself', () => {
    it('opens when warm, allowed, idle, without a probe and without leaving', () => {
      const { warm, canOpen, sources } = setup({ warm: true, canOpen: true });
      expect(sources.open).toHaveBeenCalledOnce();
      canOpen.set(false);
      TestBed.tick();
      expect(sources.open).toHaveBeenCalledOnce();
    });

    it.each<[string, Conditions]>([
      ['not warm', {}],
      ['not allowed', { warm: true, canOpen: false }],
      ['already live', { warm: true, canOpen: true, phase: 'live' }],
      ['held by the probe of another PC', { warm: true, canOpen: true, probing: true }],
      ['leaving the page', { warm: true, canOpen: true, leaving: true }],
    ])('does not open while %s', (_name, conditions) => {
      const { sources } = setup(conditions);
      expect(sources.open).not.toHaveBeenCalled();
    });
  });

  describe('locked PC (Windows secure desktop)', () => {
    it('retries by itself when the page is visible and the channel can open', () => {
      const { sources } = setup({ phase: 'locked', canOpen: true, visible: true });
      const { lockedRetry } = sources;
      expect(lockedRetry.resume).toHaveBeenCalledOnce();
    });

    it.each<[string, Conditions]>([
      ['the channel cannot open', { phase: 'locked', canOpen: false, visible: true }],
      ['the page is hidden', { phase: 'locked', canOpen: true, visible: false }],
      ['the page is leaving', { phase: 'locked', canOpen: true, visible: true, leaving: true }],
      [
        'a retry is already underway',
        { phase: 'locked', canOpen: true, visible: true, autoResume: true },
      ],
      ['the PC is not locked', { phase: 'idle', canOpen: true, visible: true }],
    ])('does not retry while %s', (_name, conditions) => {
      const { sources } = setup(conditions);
      expect(sources.lockedRetry.resume).not.toHaveBeenCalled();
    });
  });

  describe('direct channel retries at the quiet pace', () => {
    it('repeats the request every quiet interval while the channel is away', () => {
      const { warm, canOpen, sources } = setup();
      warm.set(true);
      canOpen.set(false);
      TestBed.tick();
      vi.advanceTimersByTime(QUIET_RETRY_MS);
      expect(sources.retryChannel).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(QUIET_RETRY_MS);
      expect(sources.retryChannel).toHaveBeenCalledTimes(2);
    });

    it('stops repeating when the channel is refused and resumes when it is not', () => {
      const { warm, canOpen, channelRefused, sources } = setup();
      warm.set(true);
      canOpen.set(false);
      TestBed.tick();
      vi.advanceTimersByTime(QUIET_RETRY_MS);
      expect(sources.retryChannel).toHaveBeenCalledTimes(1);
      channelRefused.set(true);
      TestBed.tick();
      vi.advanceTimersByTime(QUIET_RETRY_MS);
      expect(sources.retryChannel).toHaveBeenCalledTimes(1);
      channelRefused.set(false);
      TestBed.tick();
      vi.advanceTimersByTime(QUIET_RETRY_MS);
      expect(sources.retryChannel).toHaveBeenCalledTimes(2);
    });

    it.each<[string, Conditions]>([
      ['the screen is not warm', { canOpen: false }],
      ['the screen can already open', { warm: true, canOpen: true }],
      ['the page is hidden', { warm: true, canOpen: false, visible: false }],
      ['the page is leaving', { warm: true, canOpen: false, leaving: true }],
    ])('does not ask while %s', (_name, conditions) => {
      const { sources } = setup(conditions);
      vi.advanceTimersByTime(QUIET_RETRY_MS);
      expect(sources.retryChannel).not.toHaveBeenCalled();
    });
  });

  describe('network comes back', () => {
    it('asks for the channel again and hurries the reconnect when the channel is expected', () => {
      const { sources, view } = setup({
        warm: true,
        canOpen: false,
      });
      view.dispatchEvent(new Event('online'));
      expect(sources.retryChannel).toHaveBeenCalledOnce();
      expect(sources.reconnection.hurry).toHaveBeenCalledOnce();
    });

    it('only hurries the reconnect when the channel is not expected', () => {
      const { sources, view } = setup({ canOpen: true });
      view.dispatchEvent(new Event('online'));
      expect(sources.retryChannel).not.toHaveBeenCalled();
      expect(sources.reconnection.hurry).toHaveBeenCalledOnce();
    });

    it('retries a locked PC when the person is back', () => {
      const { sources, view } = setup({
        phase: 'locked',
        autoResume: true,
        canOpen: false,
        visible: true,
      });
      view.dispatchEvent(new Event('online'));
      expect(sources.retryChannel).not.toHaveBeenCalled();
      expect(sources.reconnection.hurry).toHaveBeenCalledOnce();
      expect(sources.lockedRetry.resume).toHaveBeenCalledOnce();
    });
  });

  describe('page shown or hidden', () => {
    it('restarts the frame loop when the page is shown again', () => {
      const { state, active } = setup();
      expect(state.link!.loop.restart).toHaveBeenCalledTimes(1);
      active.set(false);
      active.set(true);
      TestBed.tick();
      expect(state.link!.loop.restart).toHaveBeenCalledTimes(2);
    });

    it('hides the overlay layer when the page leaves the show', () => {
      const { active, sources } = setup();
      active.set(false);
      TestBed.tick();
      expect(sources.hideLayer).toHaveBeenCalledOnce();
    });
  });

  describe('phone kept awake', () => {
    it.each<[string, Conditions]>([
      ['the picture is live', { phase: 'live' }],
      ['a new connection keeps the picture', { phase: 'connecting', hasFrame: true }],
    ])('asks for the wake lock while %s', (_name, conditions) => {
      const { wakeRequest } = setup(conditions);
      expect(wakeRequest).toHaveBeenCalledExactlyOnceWith('screen');
    });

    it.each<[string, Conditions]>([
      ['the page is idle', { phase: 'idle', hasFrame: true }],
      ['the first picture has not arrived', { phase: 'connecting' }],
      ['the page is not on show', { phase: 'live', active: false }],
    ])('does not ask while %s', (_name, conditions) => {
      const { wakeRequest } = setup(conditions);
      expect(wakeRequest).not.toHaveBeenCalled();
    });

    it.each(['the preference is turned off', 'the page is destroyed'])(
      'releases the lock when %s',
      async (cause) => {
        const { keepAwake, wakeRequest, destroy } = setup({ phase: 'live' });
        const sentinel = await wakeRequest.mock.results[0].value;
        if (cause === 'the page is destroyed') destroy();
        else {
          keepAwake.set(false);
          TestBed.tick();
        }
        expect(sentinel.release).toHaveBeenCalledOnce();
      },
    );
  });

  describe('another PC is chosen', () => {
    it('stops the screen, and no longer listens once destroyed', () => {
      const { leavePc, forgetPc, sources, destroy } = setup();
      leavePc.forEach((leave) => leave());
      expect(sources.stop).toHaveBeenCalledOnce();
      expect(forgetPc).not.toHaveBeenCalled();
      destroy();
      expect(forgetPc).toHaveBeenCalledOnce();
    });
  });

  describe('API full screen', () => {
    it('notifies the chrome of every full screen change', () => {
      const { sources } = setup();
      sources.doc.dispatchEvent(new Event('fullscreenchange'));
      expect(sources.chrome.syncFullscreenChange).toHaveBeenCalledOnce();
      sources.doc.dispatchEvent(new Event('webkitfullscreenchange'));
      expect(sources.chrome.syncFullscreenChange).toHaveBeenCalledTimes(2);
    });
  });

  describe('when the page is destroyed', () => {
    it('undoes everything it wired and detaches the document listeners', () => {
      const { view, sources, destroy } = setup({ warm: true, canOpen: false });
      sources.doc.dispatchEvent(new Event('fullscreenchange'));
      expect(sources.chrome.syncFullscreenChange).toHaveBeenCalledOnce();
      destroy();
      expect(sources.loadingLight.destroy).toHaveBeenCalledOnce();
      expect(sources.pinchZoom.destroy).toHaveBeenCalledOnce();
      expect(sources.background.destroy).toHaveBeenCalledOnce();
      expect(sources.chrome.leaveFullscreen).toHaveBeenCalledTimes(1);
      // the listeners are detached: nothing reacts to the document anymore
      view.dispatchEvent(new Event('online'));
      expect(sources.retryChannel).not.toHaveBeenCalled();
      expect(sources.reconnection.hurry).not.toHaveBeenCalled();
      sources.doc.dispatchEvent(new Event('fullscreenchange'));
      expect(sources.chrome.syncFullscreenChange).toHaveBeenCalledTimes(1);
    });
  });

  describe('stage and frame sizes', () => {
    it('syncs the touch area when the stage or the frame is resized', () => {
      const seen: {
        observe: ReturnType<typeof vi.fn>;
        disconnect: ReturnType<typeof vi.fn>;
        callback: () => void;
      }[] = [];
      class ResizeObserverStub {
        readonly observe = vi.fn();
        readonly disconnect = vi.fn();
        constructor(readonly callback: () => void) {
          seen.push(this);
        }
      }
      const original = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
      (globalThis as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub as unknown;
      try {
        const { stage, frame, sources } = setup();
        const { screenInput } = sources;
        const stageElement = {} as HTMLElement;
        const frameElement = {} as HTMLElement;
        stage.set({ nativeElement: stageElement } as unknown as ElementRef<HTMLElement>);
        frame.set({ nativeElement: frameElement } as unknown as ElementRef<HTMLElement>);
        TestBed.tick();
        const observer = seen[0];
        expect(observer).toBeDefined();
        expect(observer.observe).toHaveBeenCalledWith(stageElement);
        expect(observer.observe).toHaveBeenCalledWith(frameElement);
        observer.callback!();
        expect(screenInput.syncStage).toHaveBeenCalled();

        const stageElement2 = {} as HTMLElement;
        stage.set({ nativeElement: stageElement2 } as unknown as ElementRef<HTMLElement>);
        TestBed.tick();
        expect(observer.disconnect).toHaveBeenCalledOnce();
        const next = seen[1];
        expect(next).toBeDefined();
        expect(next.observe).toHaveBeenCalledWith(stageElement2);
        expect(next.observe).toHaveBeenCalledWith(frameElement);
      } finally {
        (globalThis as { ResizeObserver?: unknown }).ResizeObserver = original;
      }
    });

    it('does not observe anything when the browser lacks ResizeObserver', () => {
      const original = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
      (globalThis as { ResizeObserver?: unknown }).ResizeObserver = undefined;
      try {
        const { stage, frame, sources } = setup();
        stage.set({ nativeElement: {} } as ElementRef<HTMLElement>);
        frame.set({ nativeElement: {} } as ElementRef<HTMLElement>);
        expect(() => TestBed.tick()).not.toThrow();
        expect(sources.screenInput.syncStage).not.toHaveBeenCalled();
      } finally {
        (globalThis as { ResizeObserver?: unknown }).ResizeObserver = original;
      }
    });
  });
});
