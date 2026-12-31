import { computed, inject, type Signal, type WritableSignal } from '@angular/core';
import { Router } from '@angular/router';
import { TOUR_CONFIG } from '../../shared/ui/tour/tour-step';
import { TourService } from '../../shared/ui/tour/tour.service';
import { PcStore } from './data/pc-store';
import { SCREEN_TIPS_CONFIG } from './data/screen-tips';
import { PcScreenTipsSeen } from './data/screen-tips-seen';
import type { ScreenPage } from './pages/screen.page';
import { PC_TOUR } from './tour/pc-tour';
import { PcArrowsOpen } from './ui/pc-arrows-open';
import { PC_ALL_KEYS, PC_BOTTOM_KEYS, PC_KEY_LOOK, type PcBottomKey } from './ui/pc-bottom-keys';
import type { PcKeysPlace } from './ui/pc-bottom-keys-state';
import type { PcIconName } from './ui/pc-icon';

/** The three-dots menu: what the bottom keys leave out, plus the rarely used pages. */
type PcMenuItem = PcBottomKey | 'tour' | 'apps' | 'fullscreen' | 'reconnect' | 'settings';

/** What the keys and the menu read and open on the shell. */
export interface PcPageKeysHost {
  readonly onScreen: Signal<boolean>;
  readonly screenTyping: Signal<boolean>;
  readonly screenLayer: () => ScreenPage | undefined;
  /** The page on the outlet, `null` while there is none. */
  readonly activePage: () => object | null;
  readonly shortcutsOpen: WritableSignal<boolean>;
  readonly mediaOpen: WritableSignal<boolean>;
  readonly clipboardOpen: WritableSignal<boolean>;
  readonly padTipsOpen: WritableSignal<boolean>;
  readonly settingsOpen: WritableSignal<boolean>;
}

/**
 * The bottom keys and the three-dots menu of the PC shell: what each one offers and what a choice does. Create it in a
 * field initializer of the component (it injects).
 */
export class PcPageKeys {
  private readonly store = inject(PcStore);
  private readonly router = inject(Router);

  private readonly arrows = inject(PcArrowsOpen);
  /** The tab on show: each one keeps its own arrows open or closed. */
  private readonly place = computed<PcKeysPlace>(() => (this.host.onScreen() ? 'screen' : 'mouse'));

  constructor(private readonly host: PcPageKeysHost) {}

  /** The bottom keys whose sheet or pad, or the phone keyboard of the screen, is open now: they stay lit. */
  readonly openedKeys = computed<readonly PcBottomKey[]>(() => {
    const open: Readonly<Record<PcBottomKey, boolean>> = {
      keyboard: this.host.onScreen() && this.host.screenTyping(),
      arrows: this.arrows.isOpen(this.place()),
      shortcuts: this.host.shortcutsOpen(),
      media: this.host.mediaOpen(),
      clipboard: this.host.clipboardOpen(),
      gestures: this.host.padTipsOpen(),
    };
    return PC_ALL_KEYS.filter((key) => open[key]);
  });
  private readonly configuredKeys = inject(PC_BOTTOM_KEYS);
  private readonly tipsConfig = inject(SCREEN_TIPS_CONFIG);
  /** The configured bar, without the keys this PC or this app does not offer. */
  readonly bottomKeys = computed(() => this.configuredKeys.filter((key) => this.offers(key)));
  /** The first-visit dot goes on whichever entry (bar key or menu line) opens the guide. */
  private readonly tipsSeen = inject(PcScreenTipsSeen);
  readonly gesturesFresh = this.tipsSeen.fresh;
  private readonly tours = inject(TourService);
  private readonly toursOn = inject(TOUR_CONFIG).enabled;

  readonly menuHeading = $localize`:@@pc.menu.title:Mais opções`;
  readonly clipboardHeading = $localize`:@@pc.menu.clipboard:Área de Transferência`;
  readonly menuLook: Readonly<Record<PcMenuItem, { icon: PcIconName; label: string }>> = {
    keyboard: { icon: 'keyboard', label: PC_KEY_LOOK.keyboard.label },
    arrows: { icon: 'arrows', label: PC_KEY_LOOK.arrows.label },
    shortcuts: { icon: 'shortcuts', label: PC_KEY_LOOK.shortcuts.label },
    media: { icon: 'media', label: PC_KEY_LOOK.media.label },
    clipboard: { icon: 'clipboard', label: this.clipboardHeading },
    gestures: { icon: 'gestures', label: PC_KEY_LOOK.gestures.label },
    tour: { icon: 'tour', label: $localize`:@@pc.menu.tour:Ver o Tour` },
    apps: { icon: 'apps', label: $localize`:@@pc.menu.apps:Controles de Apps` },
    fullscreen: { icon: 'fullscreen', label: $localize`:@@pc.menu.fullscreen:Tela Cheia` },
    reconnect: { icon: 'reconnect', label: $localize`:@@pc.menu.reconnect:Reconectar a Tela` },
    settings: { icon: 'options', label: $localize`:@@pc.more.settings:Ajustes` },
  };
  /** What the bottom keys do not have; full screen only makes sense on the screen. */
  readonly menuItems = computed<readonly PcMenuItem[]>(() => {
    const left = PC_ALL_KEYS.filter(
      (item) => !this.bottomKeys().includes(item) && this.offers(item),
    );
    // The arrows, in a bar without them, come after the lines the menu always had: those keep their places.
    const items: PcMenuItem[] = left.filter((item) => item !== 'arrows');
    if (this.toursOn && this.store.phase() === 'ready') items.push('tour');
    if (left.includes('arrows')) items.push('arrows');
    items.push('apps');
    if (this.host.onScreen()) items.push('fullscreen');
    if (this.host.onScreen() && this.host.screenLayer()?.canReconnect()) items.push('reconnect');
    items.push('settings');
    return items;
  });

  /**
   * Gestures need the guide switched on; the clipboard needs a PC that declares it. Until the PC is connected its
   * capabilities are unknown and the clipboard keeps its place, so the loading shape matches the usual bar.
   */
  private offers(key: PcBottomKey): boolean {
    if (key === 'gestures') return this.tipsConfig.enabled;
    if (key === 'clipboard')
      return this.store.phase() !== 'ready' || this.store.supportsClipboard();
    return true;
  }

  /**
   * A finger touched a bottom key. Only the keyboard key keeps the typing field alive through the blur that follows; the
   * keys that open a sheet or another page take the focus away on purpose, so holding it would leave a stale "typing" state.
   */
  press(key: PcBottomKey): void {
    if (key !== 'keyboard') return;
    // Off the screen the hidden screen layer is not the one typing: hold the visible page's field.
    if (this.host.onScreen()) this.host.screenLayer()?.holdKeyboard();
    else (this.host.activePage() as { holdKeyboard?: () => void } | null)?.holdKeyboard?.();
  }

  /**
   * A bottom key: what it opens is always over the page, never another address. The keyboard opens inside this same tap (iOS
   * only opens it from a user gesture).
   */
  choose(key: PcBottomKey): void {
    switch (key) {
      case 'keyboard':
        if (this.host.onScreen()) this.host.screenLayer()?.toggleKeyboard();
        else (this.host.activePage() as { openKeyboard?: () => void } | null)?.openKeyboard?.();
        return;
      case 'arrows':
        this.arrows.set(this.place(), !this.arrows.isOpen(this.place()));
        return;
      case 'shortcuts':
        this.host.shortcutsOpen.set(true);
        return;
      case 'media':
        this.host.mediaOpen.set(true);
        return;
      case 'clipboard':
        this.host.clipboardOpen.set(true);
        return;
      case 'gestures':
        if (!this.tipsConfig.enabled) return;
        if (this.host.onScreen()) this.host.screenLayer()?.openTips();
        else {
          this.tipsSeen.markSeen();
          this.host.padTipsOpen.set(true);
        }
        return;
    }
  }

  /** The menu line has something this account has not seen yet. */
  isFresh(item: PcMenuItem): boolean {
    if (item === 'tour') return this.tours.unfinished(PC_TOUR);
    return item === 'gestures' && this.gesturesFresh();
  }

  runMenu(item: PcMenuItem): void {
    switch (item) {
      case 'tour':
        // The tour waits for the mouse, which is what it explains.
        this.tours.request(PC_TOUR);
        if (this.host.onScreen()) void this.router.navigateByUrl('/pc');
        return;
      case 'apps':
        void this.router.navigateByUrl('/pc/controles');
        return;
      case 'settings':
        this.host.settingsOpen.set(true);
        return;
      case 'fullscreen':
        this.host.screenLayer()?.toggleFullscreen();
        return;
      case 'reconnect':
        this.host.screenLayer()?.reconnect();
        return;
      default:
        this.choose(item);
    }
  }
}
