import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { DEFAULT_TOUR_CONFIG, TOUR_CONFIG } from '../../shared/ui/tour/tour-step';
import { TourService } from '../../shared/ui/tour/tour.service';
import { PcStore } from './data/pc-store';
import { DEFAULT_SCREEN_TIPS, SCREEN_TIPS_CONFIG } from './data/screen-tips';
import { PcScreenTipsSeen } from './data/screen-tips-seen';
import { PcPageKeys } from './pc-page-keys';
import type { ScreenPage } from './pages/screen.page';
import { PC_TOUR } from './tour/pc-tour';
import { PC_ARROWS_OPEN_KEY, PcArrowsOpen } from './ui/pc-arrows-open';
import { PC_BOTTOM_KEYS, type PcBottomKey } from './ui/pc-bottom-keys';

interface Options {
  keys?: readonly PcBottomKey[];
  tips?: boolean;
  tours?: boolean;
  phase?: 'ready' | 'offline';
  clipboard?: boolean;
  onScreen?: boolean;
  layer?: boolean;
  page?: object | null;
}

function setup(options: Options = {}) {
  const onScreen = signal(options.onScreen ?? false);
  const screenTyping = signal(false);
  const shortcutsOpen = signal(false);
  const mediaOpen = signal(false);
  const clipboardOpen = signal(false);
  const padTipsOpen = signal(false);
  const settingsOpen = signal(false);
  const phase = signal(options.phase ?? 'ready');
  const supportsClipboard = signal(options.clipboard ?? true);
  const canReconnect = signal(true);
  const fresh = signal(false);
  const layer = {
    canReconnect,
    holdKeyboard: vi.fn(),
    toggleKeyboard: vi.fn(),
    openTips: vi.fn(),
    toggleFullscreen: vi.fn(),
    reconnect: vi.fn(),
  };
  const tipsSeen = { fresh, markSeen: vi.fn() };
  const tours = { request: vi.fn(), unfinished: vi.fn(() => true) };
  const router = { navigateByUrl: vi.fn(() => Promise.resolve(true)) };

  TestBed.configureTestingModule({
    providers: [
      { provide: PcStore, useValue: { phase, supportsClipboard } },
      { provide: Router, useValue: router },
      { provide: PcScreenTipsSeen, useValue: tipsSeen },
      { provide: TourService, useValue: tours },
      {
        provide: TOUR_CONFIG,
        useValue: { ...DEFAULT_TOUR_CONFIG, enabled: options.tours ?? true },
      },
      {
        provide: SCREEN_TIPS_CONFIG,
        useValue: { ...DEFAULT_SCREEN_TIPS, enabled: options.tips ?? true },
      },
      ...(options.keys ? [{ provide: PC_BOTTOM_KEYS, useValue: options.keys }] : []),
    ],
  });
  const keys = TestBed.runInInjectionContext(
    () =>
      new PcPageKeys({
        onScreen,
        screenTyping,
        screenLayer: () => ((options.layer ?? true) ? (layer as unknown as ScreenPage) : undefined),
        activePage: () => options.page ?? null,
        shortcutsOpen,
        mediaOpen,
        clipboardOpen,
        padTipsOpen,
        settingsOpen,
      }),
  );

  return {
    keys,
    onScreen,
    screenTyping,
    shortcutsOpen,
    mediaOpen,
    clipboardOpen,
    padTipsOpen,
    settingsOpen,
    phase,
    supportsClipboard,
    canReconnect,
    fresh,
    layer,
    tipsSeen,
    tours,
    router,
  };
}

describe('PcPageKeys', () => {
  beforeEach(() => localStorage.removeItem(PC_ARROWS_OPEN_KEY));
  afterEach(() => localStorage.removeItem(PC_ARROWS_OPEN_KEY));

  describe('lit and offered keys', () => {
    it('lights the keys whose sheet is open, in the fixed key order', () => {
      const state = setup();
      expect(state.keys.openedKeys()).toEqual([]);

      state.padTipsOpen.set(true);
      state.clipboardOpen.set(true);
      state.mediaOpen.set(true);
      state.shortcutsOpen.set(true);

      expect(state.keys.openedKeys()).toEqual(['shortcuts', 'media', 'clipboard', 'gestures']);
    });

    it('lights the keyboard only while typing on the screen', () => {
      const state = setup();
      state.screenTyping.set(true);
      expect(state.keys.openedKeys()).toEqual([]);

      state.onScreen.set(true);
      expect(state.keys.openedKeys()).toEqual(['keyboard']);
    });

    it('lights the arrows on the tab where they are open, and only there', () => {
      const state = setup();
      TestBed.inject(PcArrowsOpen).set('screen', true);
      expect(state.keys.openedKeys()).toEqual([]);

      state.onScreen.set(true);
      expect(state.keys.openedKeys()).toEqual(['arrows']);
    });

    it('keeps the clipboard until a connected PC turns out not to support it', () => {
      const state = setup({ phase: 'offline', clipboard: false });
      expect(state.keys.bottomKeys()).toContain('clipboard');

      state.phase.set('ready');
      expect(state.keys.bottomKeys()).not.toContain('clipboard');
      expect(state.keys.menuItems()).not.toContain('clipboard');
    });

    it('drops gestures from the bar and the menu when the guide is off', () => {
      const state = setup({ keys: ['keyboard', 'gestures'], tips: false });

      expect(state.keys.bottomKeys()).toEqual(['keyboard']);
      expect(state.keys.menuItems()).not.toContain('gestures');
    });
  });

  describe('menu items', () => {
    it('lists what the bar leaves out, then the extra pages', () => {
      const state = setup();

      expect(state.keys.menuItems()).toEqual(['gestures', 'tour', 'apps', 'settings']);
    });

    it('lists the arrows of a bar without them after the lines it always had', () => {
      const state = setup({ keys: ['keyboard', 'shortcuts', 'media'] });

      expect(state.keys.menuItems()).toEqual([
        'clipboard',
        'gestures',
        'tour',
        'arrows',
        'apps',
        'settings',
      ]);
    });

    it('offers full screen and reconnect on the screen', () => {
      const state = setup({ onScreen: true });
      expect(state.keys.menuItems()).toEqual([
        'gestures',
        'tour',
        'apps',
        'fullscreen',
        'reconnect',
        'settings',
      ]);

      state.canReconnect.set(false);
      expect(state.keys.menuItems()).not.toContain('reconnect');
    });

    it('offers no reconnect while the screen layer is missing', () => {
      const state = setup({ onScreen: true, layer: false });

      expect(state.keys.menuItems()).toContain('fullscreen');
      expect(state.keys.menuItems()).not.toContain('reconnect');
    });

    it('hides the tour when tours are off or the PC is not ready', () => {
      const off = setup({ tours: false });
      expect(off.keys.menuItems()).not.toContain('tour');

      TestBed.resetTestingModule();
      const offline = setup({ phase: 'offline' });
      expect(offline.keys.menuItems()).not.toContain('tour');
    });

    it('marks the unfinished tour and the unseen guide as fresh', () => {
      const state = setup();

      expect(state.keys.isFresh('tour')).toBe(true);
      expect(state.tours.unfinished).toHaveBeenCalledWith(PC_TOUR);
      expect(state.keys.isFresh('gestures')).toBe(false);

      state.fresh.set(true);
      expect(state.keys.isFresh('gestures')).toBe(true);
      expect(state.keys.isFresh('apps')).toBe(false);
    });
  });

  describe('press', () => {
    it('holds the screen keyboard on the screen', () => {
      const page = { holdKeyboard: vi.fn() };
      const state = setup({ onScreen: true, page });

      state.keys.press('keyboard');

      expect(state.layer.holdKeyboard).toHaveBeenCalledOnce();
      expect(page.holdKeyboard).not.toHaveBeenCalled();
    });

    it('holds the visible page keyboard off the screen', () => {
      const page = { holdKeyboard: vi.fn() };
      const state = setup({ page });

      state.keys.press('keyboard');

      expect(page.holdKeyboard).toHaveBeenCalledOnce();
      expect(state.layer.holdKeyboard).not.toHaveBeenCalled();
    });

    it('ignores other keys', () => {
      const state = setup({ onScreen: true });

      state.keys.press('media');

      expect(state.layer.holdKeyboard).not.toHaveBeenCalled();
    });

    it.each([null, {}])('tolerates a page without a keyboard: %j', (page) => {
      const state = setup({ page });

      expect(() => {
        state.keys.press('keyboard');
        state.keys.choose('keyboard');
      }).not.toThrow();
    });
  });

  describe('choose', () => {
    it('toggles the screen keyboard on the screen', () => {
      const state = setup({ onScreen: true });

      state.keys.choose('keyboard');

      expect(state.layer.toggleKeyboard).toHaveBeenCalledOnce();
    });

    it('opens the visible page keyboard off the screen', () => {
      const page = { openKeyboard: vi.fn() };
      const state = setup({ page });

      state.keys.choose('keyboard');

      expect(page.openKeyboard).toHaveBeenCalledOnce();
      expect(state.layer.toggleKeyboard).not.toHaveBeenCalled();
    });

    it.each(['shortcuts', 'media', 'clipboard'] as const)('opens the %s sheet', (key) => {
      const state = setup();

      state.keys.choose(key);

      expect(state.keys.openedKeys()).toEqual([key]);
      expect(state.router.navigateByUrl).not.toHaveBeenCalled();
    });

    it.each([true, false])('opens and closes the arrows of the tab (screen: %s)', (onScreen) => {
      const page = { openKeyboard: vi.fn() };
      const state = setup({ onScreen, page });
      const arrows = TestBed.inject(PcArrowsOpen);
      const open = () => [arrows.isOpen('mouse'), arrows.isOpen('screen')];

      state.keys.choose('arrows');
      expect(open()).toEqual([!onScreen, onScreen]);
      expect(page.openKeyboard).not.toHaveBeenCalled();
      expect(state.layer.toggleKeyboard).not.toHaveBeenCalled();

      state.keys.choose('arrows');
      expect(open()).toEqual([false, false]);
    });

    it('opens the guide of the screen on the screen', () => {
      const state = setup({ onScreen: true });

      state.keys.choose('gestures');

      expect(state.layer.openTips).toHaveBeenCalledOnce();
      expect(state.padTipsOpen()).toBe(false);
    });

    it('opens the pad guide off the screen and marks it seen', () => {
      const state = setup();

      state.keys.choose('gestures');

      expect(state.padTipsOpen()).toBe(true);
      expect(state.tipsSeen.markSeen).toHaveBeenCalledOnce();
    });

    it('does nothing for gestures when the guide is off', () => {
      const state = setup({ tips: false });

      state.keys.choose('gestures');

      expect(state.padTipsOpen()).toBe(false);
      expect(state.tipsSeen.markSeen).not.toHaveBeenCalled();
    });
  });

  describe('runMenu', () => {
    it('requests the tour and leaves the screen for the mouse', () => {
      const state = setup({ onScreen: true });

      state.keys.runMenu('tour');

      expect(state.tours.request).toHaveBeenCalledWith(PC_TOUR);
      expect(state.router.navigateByUrl).toHaveBeenCalledWith('/pc');
    });

    it('requests the tour without navigating off the screen', () => {
      const state = setup();

      state.keys.runMenu('tour');

      expect(state.tours.request).toHaveBeenCalledWith(PC_TOUR);
      expect(state.router.navigateByUrl).not.toHaveBeenCalled();
    });

    it('navigates to the app controls', () => {
      const state = setup();

      state.keys.runMenu('apps');

      expect(state.router.navigateByUrl).toHaveBeenCalledWith('/pc/controles');
    });

    it('opens the settings', () => {
      const state = setup();

      state.keys.runMenu('settings');

      expect(state.settingsOpen()).toBe(true);
    });

    it('forwards full screen and reconnect to the screen layer', () => {
      const state = setup({ onScreen: true });

      state.keys.runMenu('fullscreen');
      state.keys.runMenu('reconnect');

      expect(state.layer.toggleFullscreen).toHaveBeenCalledOnce();
      expect(state.layer.reconnect).toHaveBeenCalledOnce();
    });

    it('treats a bottom key listed in the menu like the key itself', () => {
      const state = setup();

      state.keys.runMenu('media');

      expect(state.mediaOpen()).toBe(true);
    });
  });
});
