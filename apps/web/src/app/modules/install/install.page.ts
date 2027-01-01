import { DOCUMENT, Location } from '@angular/common';
import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import app from '../../../../public/instalar/app.json';
import { BRAND_MARK } from '../../core/brand/brand-mark';
import { readNativeShell } from '../../core/native/native-shell';
import { ShellBuild } from '../../core/native/shell-update/shell-build';
import { isGoogleChrome } from '../../core/pwa/app-revision';
import { isAndroid, isIos, isStandalone } from '../../core/pwa/install-env';
import { ANDROID_GUIDE, GUIDES, System, isPhoneSystem } from '../../core/pwa/install-guides';
import {
  INSTALL_ENV,
  INSTALL_NAVIGATE,
  InstallHintService,
} from '../../core/pwa/install-hint.service';
import { InstallPromptCapture } from '../../core/pwa/install-prompt-capture';
import { REINSTALL_PARAM } from '../../core/pwa/reinstall-link';
import { SessionState } from '../../core/session/session-state';
import { PageTopBar } from '../../shared/ui/page-top-bar';

/**
 * Public page `/instalar`: how to get the app. The first screen holds only the system in use and its one main action; the steps
 * come when they matter and the rest stays closed. The install request, the state of the device and its browser come from the same service as the
 * install hint.
 *
 * Opened by the screen of an old web app (`REINSTALL_PARAM`), it only replaces that app: on Android the old one is updated in place, on
 * a computer it is removed and the new one installed.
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
  private readonly asking = signal(false);
  protected readonly build = inject(ShellBuild);

  private readonly session = inject(SessionState);
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private readonly doc = inject(DOCUMENT);
  private readonly navigate = inject(INSTALL_NAVIGATE);
  private readonly fromApp = this.cameFromApp();
  /** The account this device remembers: known without a request, and forgotten when the session ends. */
  protected readonly signedIn = computed(() => this.session.accountId() !== null);

  protected readonly mark = BRAND_MARK;
  protected readonly tick = 'M5 12.5l4.5 4.5L19 7.5';
  protected readonly removeIcon = 'M5 7h14M10 4h4M7 7l1 13h8l1-13M10 11v5M14 11v5';
  protected readonly installIcon = ANDROID_GUIDE.steps[0].icon;
  protected readonly texts = {
    installed: $localize`:@@install.page.installed:Já está instalado`,
    done: $localize`:@@install.page.done:Pronto. O UniOver já está na sua tela inicial.`,
    again: $localize`:@@install.page.again:Baixar de Novo`,
    next: $localize`:@@install.page.next:Próximos Passos`,
  };
  protected readonly current = GUIDES.find(({ name }) => name === this.system())!;
  /** The other systems, phones apart from computers and the kind in use first, with the steps in one short text. */
  protected readonly others = [
    { id: 'phones', title: $localize`:@@install.page.phones:No Celular`, phone: true },
    { id: 'computers', title: $localize`:@@install.page.computers:No Computador`, phone: false },
  ]
    .sort((a) => (a.phone === isPhoneSystem(this.current.name) ? -1 : 1))
    .map(({ id, title, phone }) => ({
      id,
      title,
      guides: GUIDES.filter(
        (guide) => guide !== this.current && isPhoneSystem(guide.name) === phone,
      ).map((guide) => ({
        ...guide,
        how: [...(guide.steps ?? []).map(({ text }) => text), guide.note]
          .filter(Boolean)
          .join('. '),
      })),
    }));
  /** An old web app is being replaced here. The Android app is updated in place, and an iPhone has its own steps. */
  protected readonly reinstall =
    new URL(this.location.path(), 'https://x').searchParams.has(REINSTALL_PARAM) &&
    this.current.name !== 'iPhone' &&
    readNativeShell(this.env.userAgent) === null;
  /** The request itself, not `mode()`: that one still counts the old app, which the browser told of when the page opened. */
  protected readonly canReinstall = computed(() => this.capture.promptEvent() !== null);
  /** On Android the old app is updated in place, unless the browser offers to install: then there is none. */
  protected readonly inPlace = computed(
    () => this.current.name === 'Android' && !this.canReinstall(),
  );
  /** The words of the message are only known for Chrome. */
  protected readonly chrome = !!this.doc.defaultView && isGoogleChrome(this.doc.defaultView);
  /** Only a browser that has install requests can hand one over later. */
  protected readonly hasRequests = 'onbeforeinstallprompt' in (this.doc.defaultView ?? {});
  protected readonly sha256 = ANDROID_GUIDE.download.sha256;
  /** The download was touched: its steps take the place of the main action. */
  protected readonly started = signal(false);
  /** The browser handed over its install request: one button opens the dialog of the system. */
  protected readonly ready = computed(() => this.hint.mode() === 'native');
  protected readonly elsewhere = computed(() => /^ios-(other|in-app)$/.test(this.hint.mode()));
  private readonly justInstalled = computed(() => this.accepted() || this.capture.installed());
  /**
   * On Android only the app itself counts: the browser shortcut is not the app. On an iPhone there is always a way to install
   * until it is done; on a computer, silence may be a browser without one.
   */
  protected readonly installed = computed(() => {
    // What is there may be the old one: only an installation made from this page counts.
    if (this.reinstall) return this.current.name !== 'Android' && this.justInstalled();
    if (this.current.name === 'Android') return readNativeShell(this.env.userAgent) !== null;
    if (this.hint.mobile) return this.hint.mode() === 'none';
    return this.justInstalled() || (isStandalone(this.env) && !this.hint.foreignAppWindow());
  });
  protected readonly done = computed(() => this.installed() || this.justInstalled());
  /** There is something to install here. The program of the PC is worth it also next to the installed web app. */
  protected readonly guide = computed(
    () => !this.reinstall && (!this.installed() || this.current.name === 'Windows'),
  );
  /** This is the Android app and the site offers a newer one. The build tells: `x.y.z` is the same in two builds of a version. */
  protected readonly newer = computed(() => {
    const build = this.build.installed();
    if (this.current.name !== 'Android' || !this.installed() || build === undefined) return false;
    return build === null || build < app.android.build;
  });
  /** The browser shortcut is already there, or this is the app: nothing to say about creating one. */
  protected readonly shortcutDone = computed(() => this.hint.mode() === 'none');

  constructor() {
    this.hint.start();
    if (!this.reinstall) return;
    const again = () => this.askAgain();
    this.doc.addEventListener('visibilitychange', again);
    inject(DestroyRef).onDestroy(() => this.doc.removeEventListener('visibilitychange', again));
  }

  /**
   * The browser may look for something to install only when a page loads, and the old app was still there then: whoever comes
   * back without a request gets the page loaded again.
   */
  private askAgain(): void {
    const { visibilityState, defaultView: win } = this.doc;
    if (visibilityState !== 'visible' || !win?.navigator.onLine || !this.hasRequests) return;
    if (this.canReinstall() || this.asking() || this.done()) return;
    this.navigate(win.location.href);
  }

  protected back(): void {
    if (this.fromApp) this.location.back();
    else void this.router.navigateByUrl('/');
  }

  protected async install(): Promise<void> {
    this.asking.set(true);
    if ((await this.hint.prompt()) === 'accepted') this.accepted.set(true);
    this.asking.set(false);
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
