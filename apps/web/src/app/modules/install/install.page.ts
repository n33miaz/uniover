import { Location } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import app from '../../../../public/instalar/app.json';
import { BRAND_MARK } from '../../core/brand/brand-mark';
import { readNativeShell } from '../../core/native/native-shell';
import { ShellBuild } from '../../core/native/shell-update/shell-build';
import { isAndroid, isIos, isStandalone } from '../../core/pwa/install-env';
import { GROUPS, System } from '../../core/pwa/install-guides';
import { INSTALL_ENV, InstallHintService } from '../../core/pwa/install-hint.service';
import { InstallPromptCapture } from '../../core/pwa/install-prompt-capture';
import { SessionState } from '../../core/session/session-state';
import { PageTopBar } from '../../shared/ui/page-top-bar';

/**
 * Public page `/instalar`: how to get the app, phones apart from computers. The group and the system in use come first and
 * hold the one main action. The install request, the state of the device and its browser come from the same service as the
 * install hint.
 *
 * A signed-in person also gets the bar of the other screens, with the way back.
 */
@Component({
  selector: 'app-install-page',
  imports: [PageTopBar, RouterLink],
  templateUrl: './install.page.html',
  styleUrl: './install.page.css',
})
export class InstallPage {
  private readonly env = inject(INSTALL_ENV);
  private readonly hint = inject(InstallHintService);
  private readonly capture = inject(InstallPromptCapture);
  private readonly accepted = signal(false);
  protected readonly build = inject(ShellBuild);

  private readonly session = inject(SessionState);
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private readonly fromApp = this.cameFromApp();
  /** The account this device remembers: known without a request, and forgotten when the session ends. */
  protected readonly signedIn = computed(() => this.session.accountId() !== null);

  protected readonly mark = BRAND_MARK;
  protected readonly tick = 'M5 12.5l4.5 4.5L19 7.5';
  protected readonly turn =
    'M20 12a8 8 0 0 1-14.3 4.9M4 12a8 8 0 0 1 14.3-4.9M18.5 3v4.3h-4.3M5.5 21v-4.3h4.3';
  protected readonly current = this.system();
  protected readonly groups = inUseFirst(GROUPS, ({ guides }) =>
    guides.some(({ name }) => name === this.current),
  ).map(({ label, guides }) => ({
    label,
    guides: inUseFirst(guides, ({ name }) => name === this.current),
  }));
  /** The browser handed over its install request: one button opens the dialog of the system. */
  protected readonly ready = computed(() => this.hint.mode() === 'native');
  protected readonly elsewhere = computed(() => /^ios-(other|in-app)$/.test(this.hint.mode()));
  protected readonly justInstalled = computed(() => this.accepted() || this.capture.installed());
  /**
   * On Android only the app itself counts: the browser shortcut is not the app. On an iPhone there is always a way to install
   * until it is done; on a computer, silence may be a browser without one.
   */
  protected readonly installed = computed(() => {
    if (this.current === 'Android') return readNativeShell(this.env.userAgent) !== null;
    if (this.hint.mobile) return this.hint.mode() === 'none';
    return this.justInstalled() || (isStandalone(this.env) && !this.hint.foreignAppWindow());
  });
  /** This is the Android app and the site offers a newer one. The build tells: `x.y.z` is the same in two builds of a version. */
  protected readonly newer = computed(() => {
    const build = this.build.installed();
    if (this.current !== 'Android' || !this.installed() || build === undefined) return false;
    return build === null || build < app.android.build;
  });
  /** The browser shortcut is already there, or this is the app: nothing to say about creating one. */
  protected readonly shortcutDone = computed(() => this.hint.mode() === 'none');

  constructor() {
    this.hint.start();
  }

  protected back(): void {
    if (this.fromApp) this.location.back();
    else void this.router.navigateByUrl('/');
  }

  protected async install(): Promise<void> {
    if ((await this.hint.prompt()) === 'accepted') this.accepted.set(true);
  }

  /**
   * Whether the entry before this one is a screen of the app. The answer is kept in the history entry of the page: on a
   * reload, or when the browser comes back to it, the router no longer tells.
   */
  private cameFromApp(): boolean {
    const state = this.location.getState() as { fromApp?: boolean } | null;
    if (state?.fromApp) return true;
    const visit = this.router.currentNavigation();
    if (visit?.trigger !== 'imperative' || !visit.previousNavigation) return false;
    this.location.replaceState(this.location.path(true), '', { ...state, fromApp: true });
    return true;
  }

  private system(): System {
    if (isIos(this.env)) return 'iPhone';
    if (isAndroid(this.env)) return 'Android';
    return /\bMacintosh\b/.test(this.env.userAgent) ? 'Mac' : 'Windows';
  }
}

/** The same list with the item in use at the top; the others keep their order. */
function inUseFirst<T>(items: readonly T[], inUse: (item: T) => boolean): T[] {
  return [...items].sort((a, b) => Number(inUse(b)) - Number(inUse(a)));
}
