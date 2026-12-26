import { DOCUMENT, NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  effect,
  computed,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { SlowCommandNotice } from '../../core/connectivity/slow-command-notice';
import { PcChoice } from '../../core/direct/pc-choice';
import { PcAvailability } from '../../core/modules/pc-availability';
import { PcArmed } from './data/pc-armed';
import { PcDirect } from './data/pc-direct';
import { PcLook } from './data/pc-look';
import { PcSharing } from './data/pc-sharing';
import { PcStore } from './data/pc-store';
import { PhoneWake } from './data/phone-wake';
import { PcSwitcherBar } from './ui/switcher-bar';
import { PcScreenAccess } from './data/screen-access';
import { SCREEN_TIPS_CONFIG, screenTips } from './data/screen-tips';
import { PcScreenTipsSeen } from './data/screen-tips-seen';
import {
  PC_ALL_KEYS,
  PC_BOTTOM_KEYS,
  PC_KEY_LOOK,
  PcBottomKeys,
  type PcBottomKey,
} from './ui/pc-bottom-keys';
import { PcIcon } from './ui/pc-icon';
import { StatusDot } from '../../shared/ui/status-dot';
import { TvIcon } from '../../shared/ui/tv-icon';
import { PressFx } from '../../shared/ui/press-fx';
import { TOUR_CONFIG } from '../../shared/ui/tour/tour-step';
import { TourService } from '../../shared/ui/tour/tour.service';
import { PcListSheet } from './ui/pc-list-sheet';
import { PcOptions, hasOtherPc } from './ui/pc-options';
import { PcPadSettingsSheet } from './ui/pad-settings-sheet';
import { PcLoading } from './ui/pc-loading';
import { PcSheet } from './ui/pc-sheet';
import { PcPhoneWake } from './ui/pc-phone-wake';
import { PcWake } from './ui/pc-wake';
import { PcShortcutSheet } from './ui/shortcut-sheet';
import { ScreenTipsSheet } from './ui/screen-tips-sheet';
import { ClipboardPage } from './pages/clipboard.page';
import { MediaPage } from './pages/media.page';
import type { MousePage } from './pages/mouse.page';
import { PcPowerWindow } from './pages/power.page';
import { ScreenPage } from './pages/screen.page';
import { landscapeWatch } from './pc-landscape';
import { pcDotPhase, pcStatusHint, pcStatusLabel } from './pc-status';
import { PC_TOUR } from './tour/pc-tour';
import type { PcIconName } from './ui/pc-icon';

/** The three-dots menu: what the bottom keys leave out, plus the rarely used pages. */
type PcMenuItem = PcBottomKey | 'tour' | 'apps' | 'fullscreen' | 'reconnect' | 'settings';
/** How many letters of the name fit whole and at the middle size: the TV header's limits. */
const TITLE_SHORT_MAX = 6;
const TITLE_MEDIUM_MAX = 12;
/** How many rows a page of the control draws while the first answer has not arrived. */
const SUB_PAGE_ROWS = 4;
/** The page that stays with the owner of a computer, whatever was shared. */
const FILES_PAGE = '/pc/arquivos';
/** The address that opens the power window. */
const POWER_PAGE = '/pc/energia';
import { PcSwitchAway } from './input/switch-away';
import { watchAvailableHeight, type ViewportWatch } from './input/viewport-fit';

/**
 * Casca do módulo: o estado do PC e, embaixo, a aba aberta. O estado é o ponto do cabeçalho, com a palavra para o leitor de
 * tela; nas páginas com o cabeçalho do app ele fica à direita, acima do conteúdo. Sem PC conectado nenhuma aba mostraria um controle que não
 * leva a lugar nenhum, então no lugar dela ficam uma frase curta e o botão. Enquanto a primeira leitura não chega,
 * o esqueleto tem a forma da tela do mouse, ou das linhas de uma página (a tela não pula quando o estado chega).
 *
 * A altura é medida (ver `watchAvailableHeight`): a tela do mouse ocupa exatamente o que sobra entre o cabeçalho e a barra
 * de abas, com ou sem o aviso de versão nova, e as outras abas têm no mínimo essa altura e crescem com o conteúdo.
 */
@Component({
  selector: 'app-pc-page',
  imports: [
    ClipboardPage,
    MediaPage,
    NgTemplateOutlet,
    RouterLink,
    RouterOutlet,
    PcListSheet,
    PcOptions,
    PcPadSettingsSheet,
    PcLoading,
    PcSwitcherBar,
    SlowCommandNotice,
    PcBottomKeys,
    PcIcon,
    TvIcon,
    StatusDot,
    PressFx,
    PcSheet,
    PcPhoneWake,
    PcWake,
    PcShortcutSheet,
    ScreenTipsSheet,
    PcPowerWindow,
    ScreenPage,
  ],
  host: {
    'data-screen-ready': 'pc',
    '[class.landscape]': 'landscape()',
  },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      #screen
      class="pc"
      [class.fill]="filled()"
      [class.switch-away]="switchAway.away()"
      [class.switch-at-once]="switchAway.atOnce()"
      [style.--pc-switch-h.px]="switchHeight()"
      [attr.data-phase]="store.phase()"
      [style.--pc-h]="height() === null ? null : height() + 'px'"
      [style.--pc-tabs]="tabsHeight() === null ? null : tabsHeight() + 'px'"
    >
      @if (remote()) {
        <!--
          The TV remote header (shared stylesheet and the TV icons and status dot): back and the menu on the left, the
          name in the middle of the screen, the state dot and power on the right.
        -->
        <header class="head" [style.--items]="2">
          <div class="lead">
            <a
              routerLink="/"
              class="circle back"
              appPressFx="back"
              aria-label="Voltar ao Início"
              i18n-aria-label="@@pc.header.back"
            >
              <app-tv-icon name="arrow-back" />
            </a>
            <button
              type="button"
              class="circle bare"
              appPressFx="more"
              [attr.aria-haspopup]="'dialog'"
              aria-label="Mais opções"
              i18n-aria-label="@@pc.header.menu"
              (click)="menuOpen.set(true)"
            >
              <app-tv-icon name="more" />
            </button>
          </div>
          <div class="name" [attr.data-size]="titleSize()">
            <h1>
              <!-- The TV's title: the name with the loose arrow beside it, which opens the list of PCs. -->
              <button
                type="button"
                class="title switcher"
                [class.waiting]="titleWaiting()"
                [attr.aria-haspopup]="'dialog'"
                [attr.title]="switchHint"
                (click)="pcsOpen.set(true)"
              >
                <span class="label"
                  ><span class="title-text">{{ title() }}</span
                  ><app-tv-icon class="chevron" name="down"
                /></span>
              </button>
            </h1>
          </div>
          <div class="actions">
            <ng-container [ngTemplateOutlet]="state" />
            @if (sharing.can('power')) {
              <button
                type="button"
                class="circle power"
                appPressFx="power"
                [attr.aria-haspopup]="'dialog'"
                aria-label="Energia do PC"
                i18n-aria-label="@@pc.header.power"
                [attr.data-restart]="store.supportsPowerV2() ? '' : null"
                [disabled]="store.phase() !== 'ready'"
                (click)="powerOpen.set(true)"
              >
                <app-tv-icon name="power" />
              </button>
            }
          </div>
        </header>
        @if (screenReady()) {
          <!-- Its place, which the area takes while the mouse is in use, and the piece that slides out of it. -->
          <div class="switch-place">
            <div #switchSlide class="switch-slide">
              <nav
                class="seg"
                [class.right]="onScreen()"
                [attr.data-touch]="access.touch() ? '' : null"
                aria-label="Mouse ou tela"
                i18n-aria-label="@@pc.switch.label"
                (focusin)="onSwitchFocus($event)"
                (focusout)="switchFocused.set(false)"
              >
                <a
                  routerLink="/pc"
                  [attr.tabindex]="switchAway.away() ? -1 : null"
                  [attr.aria-current]="onScreen() ? null : 'page'"
                  i18n="@@pc.switch.mouse"
                  >Mouse</a
                >
                <a
                  routerLink="/pc/tela"
                  [attr.tabindex]="switchAway.away() ? -1 : null"
                  [attr.aria-current]="onScreen() ? 'page' : null"
                  i18n="@@pc.switch.screen"
                  >Tela</a
                >
              </nav>
            </div>
          </div>
        }
      } @else {
        <ng-container [ngTemplateOutlet]="state" />
      }

      <!-- The state: a dot in both headers, with its word for the screen reader. -->
      <ng-template #state>
        <p
          class="status"
          role="status"
          [attr.data-phase]="store.phase()"
          [attr.data-transport]="store.phase() === 'ready' ? direct.mode() : null"
          [attr.title]="statusHint()"
        >
          <app-status-dot [phase]="dotPhase()" />
          <span class="ui-visually-hidden">{{ statusLabel() }}</span>
        </p>
      </ng-template>

      @switch (store.phase()) {
        @case ('loading') {
          <app-pc-loading
            class="loading"
            [page]="waitShape()"
            [rows]="remote() ? 0 : SUB_PAGE_ROWS"
            [withSwitch]="remote() && look.expectsSwitch()"
            [keys]="remote() && !onScreen() ? bottomKeys() : []"
          />
        }
        @case ('unavailable') {
          <div class="empty ui-rise">
            <svg viewBox="0 0 24 24" aria-hidden="true" class="art">
              <rect x="3" y="4" width="18" height="12" rx="2" />
              <path [attr.d]="'M8 20h8M12 16v4'" />
            </svg>
            <h2 i18n="@@pc.unavailable.title">Nenhum PC Seu Conectado</h2>
            <p i18n="@@pc.unavailable.text">
              Conecte o PC com um link e um QR: o controle já vem ligado.
            </p>
            <a routerLink="/conectar" class="ui-btn primary" i18n="@@pc.unavailable.install">
              Conectar o PC
            </a>
          </div>
        }
        @case ('offline') {
          <div class="empty ui-rise">
            <svg viewBox="0 0 24 24" aria-hidden="true" class="art asleep">
              <rect x="3" y="4" width="18" height="12" rx="2" />
              <path [attr.d]="'M8 20h8M12 16v4'" />
              <path [attr.d]="'M9.5 7.25h5l-5 5.5h5'" />
            </svg>
            @if (otherPc()) {
              <h2 i18n="@@pc.offline.title-named">{{ title() }} Está Desconectado</h2>
              <p i18n="@@pc.offline.text-other">Ligue o PC ou escolha outro.</p>
              <app-pc-options class="others" />
              <app-pc-wake />
            } @else {
              <h2 i18n="@@pc.offline.title">PC Desconectado</h2>
              <p i18n="@@pc.offline.text">Ligue o PC e espere ele conectar.</p>
            }
            <app-pc-phone-wake />
            <button type="button" class="ui-btn" [attr.aria-busy]="retrying()" (click)="retry()">
              @if (retrying()) {
                <span class="ui-spinner" aria-hidden="true"></span>
              }
              <ng-container i18n="@@pc.retry">Tentar de Novo</ng-container>
            </button>
          </div>
        }
        @default {
          <div class="area">
            <router-outlet (activate)="onActivate($event)" (deactivate)="onDeactivate()" />
            @if (screenReady()) {
              <!-- Mounted from the start and kept: the screen is already open (slowly refreshed) when the person switches to it. -->
              @defer (on immediate) {
                <!-- It keeps the full height off the screen too: its frame must not shrink while it fades. -->
                <app-pc-screen-page
                  #screenLayer
                  class="screen-layer"
                  [class.shown]="onScreen()"
                  [active]="onScreen()"
                  [warm]="true"
                  [fit]="landscape()"
                  [grow]="(!onScreen() || keysHidden()) && !landscape()"
                />
              }
            }
          </div>
        }
      }
      @if (remote() && store.phase() === 'ready') {
        <app-pc-bottom-keys
          class="bottom"
          [keys]="bottomKeys()"
          [opened]="openedKeys()"
          [marked]="gesturesFresh() ? ['gestures'] : []"
          [disabled]="!store.canSend()"
          [collapsible]="onScreen()"
          [collapsed]="onScreen() && keysHidden()"
          [side]="landscape()"
          (pressing)="press($event)"
          (chosen)="choose($event)"
          (flip)="keysHidden.set(!keysHidden())"
        />
      }
      @if (menuOpen()) {
        <app-pc-sheet #menu [heading]="menuHeading" (closed)="menuOpen.set(false)">
          <ul class="menu">
            @for (item of menuItems(); track item) {
              <li>
                <button
                  type="button"
                  [appPressFx]="'pop'"
                  [class.fresh]="isFresh(item)"
                  (click)="menu.closeNow(); runMenu(item)"
                >
                  <app-pc-icon [name]="menuLook[item].icon" />
                  <span>{{ menuLook[item].label }}</span>
                </button>
              </li>
            }
          </ul>
        </app-pc-sheet>
      }
      @if (pcsOpen()) {
        <app-pc-list-sheet [title]="title()" (closed)="pcsOpen.set(false)" />
      }
      @if (powerOpen() && sharing.can('power')) {
        <app-pc-power-window (closed)="powerOpen.set(false)" />
      }
      @if (shortcutsOpen()) {
        <app-pc-shortcut-sheet (closed)="shortcutsOpen.set(false)" (media)="mediaOpen.set(true)" />
      }
      @if (mediaOpen()) {
        <app-pc-sheet [heading]="mediaHeading" [showHeading]="true" (closed)="mediaOpen.set(false)">
          <app-pc-media-page />
          <div class="sheet-foot"><ng-container [ngTemplateOutlet]="alerts" /></div>
        </app-pc-sheet>
      }
      @if (clipboardOpen()) {
        <app-pc-sheet
          [heading]="clipboardHeading"
          [showHeading]="true"
          (closed)="clipboardOpen.set(false)"
        >
          <app-pc-clipboard-page />
          <div class="sheet-foot"><ng-container [ngTemplateOutlet]="alerts" /></div>
        </app-pc-sheet>
      }
      @if (settingsOpen()) {
        <app-pc-pad-settings-sheet (closed)="settingsOpen.set(false)" />
      }
      @if (padTipsOpen()) {
        <app-pc-screen-tips-sheet [tips]="padTips" (closed)="padTipsOpen.set(false)" />
      }

      <!-- Under an open sheet nothing can be read or touched: the sheet carries the bar and the notice instead. -->
      @if (!overPage()) {
        <ng-container [ngTemplateOutlet]="alerts" />
      }
      <ng-template #alerts>
        <!-- Com o Alt segurado a barra do "Trocar janela" acompanha qualquer aba: ninguém fica sem como soltá-lo. -->
        <app-pc-switcher-bar class="switcher" [class.float]="filled() && !overPage()" />

        @if (sharing.ended(); as access) {
          <div
            class="notice ui-notice bad ui-rise"
            role="alert"
            [class.float]="filled() && !overPage()"
          >
            @if (access.what === 'pc') {
              <span i18n="@@pc.access-ended.pc">Seu acesso a {{ access.name }} acabou.</span>
            } @else {
              <span i18n="@@pc.access-ended.screen"
                >Você não pode mais ver a tela de {{ access.name }}.</span
              >
            }
            <button
              type="button"
              class="ui-btn secondary"
              (click)="sharing.dismissEnded()"
              i18n="@@pc.removed.dismiss"
            >
              Entendi
            </button>
          </div>
        } @else if (choice.removed(); as gone) {
          <div
            class="notice ui-notice bad ui-rise"
            role="alert"
            [class.float]="filled() && !overPage()"
          >
            <span i18n="@@pc.removed.text"
              >{{ gone.name }} não está mais na sua conta. O controle voltou para o PC padrão.</span
            >
            <button
              type="button"
              class="ui-btn secondary"
              (click)="choice.dismissRemoved()"
              i18n="@@pc.removed.dismiss"
            >
              Entendi
            </button>
          </div>
        } @else if (shellNotice(); as notice) {
          <div
            class="notice ui-notice bad ui-rise"
            role="alert"
            [class.float]="filled() && !overPage()"
          >
            <span>{{ notice.message }}</span>
            @if (canRetryDeviceApproval(notice.kind)) {
              <button
                type="button"
                class="ui-btn secondary"
                (click)="retryDeviceApproval()"
                i18n="@@pc.approval.retry"
              >
                Tentar de Novo
              </button>
            }
          </div>
        }
      </ng-template>
      <app-slow-command-notice [module]="'pc'" />
    </section>
  `,
  styleUrls: [
    '../../shared/ui/remote-header.css',
    './ui/pc-frame.css',
    './pc-page.css',
    './input/switch-away.css',
  ],
})
export class PcPage {
  protected readonly store = inject(PcStore);
  protected readonly SUB_PAGE_ROWS = SUB_PAGE_ROWS;
  protected readonly direct = inject(PcDirect);
  protected readonly look = inject(PcLook);
  protected readonly choice = inject(PcChoice);
  protected readonly sharing = inject(PcSharing);
  private readonly availability = inject(PcAvailability);
  private readonly doc = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private watch: ViewportWatch | null = null;
  private readonly screen = viewChild.required<ElementRef<HTMLElement>>('screen');
  /** A aba aberta pede a altura toda (a do mouse); as outras crescem com o conteúdo. */
  protected readonly fill = signal(false);
  /** A aba aberta mostra agora um aviso próprio no mesmo lugar (o do mouse): um aviso por vez, o dela é o mais novo. */
  private readonly pageToastShown = signal<(() => boolean) | null>(null);
  protected readonly pageToast = computed(() => this.pageToastShown()?.() ?? false);
  /** The page or the sheet on show tells its own failures. */
  private readonly pageTellsFailures = signal(false);
  /**
   * The failure the shell tells: not the one that is already told where the person looks. One that waits for a yes on the
   * PC always shows, because the button that asks again is here.
   */
  protected readonly shellNotice = computed(() => {
    const notice = this.store.notice();
    if (notice === null || this.pageToast()) return null;
    const told =
      this.clipboardOpen() || this.powerOpen() || this.shortcutsOpen() || this.pageTellsFailures();
    return told && !this.canRetryDeviceApproval(notice.kind) ? null : notice;
  });
  /** A altura que sobra entre o cabeçalho e a barra de abas, em pixels; `null` até a primeira medida. */
  protected readonly height = signal<number | null>(null);
  /** A altura medida da barra de abas (a folga da barra do "Trocar janela" acima dela); `null` até a primeira medida. */
  protected readonly tabsHeight = signal<number | null>(null);

  private readonly router = inject(Router);
  protected readonly access = inject(PcScreenAccess);
  private readonly url = toSignal(
    this.router.events.pipe(
      filter((event) => event instanceof NavigationEnd),
      map(() => this.router.url),
    ),
    { initialValue: this.router.url },
  );
  /** The matched segments only: query, fragment and segment parameters (`/pc/tela;origem=mouse`) do not change the area. */
  private readonly path = computed(() => {
    const primary = this.router.parseUrl(this.url()).root.children['primary'];
    return `/${primary?.segments.map((segment) => segment.path).join('/') ?? ''}`;
  });
  /** The remote has the full height from its first frame, before the page inside it says so. */
  protected readonly filled = computed(() => this.fill() || this.remote());
  /** The PC screen is the area on show (its layer is visible and refreshes at full rate). */
  protected readonly onScreen = computed(() => this.path() === '/pc/tela');
  /** Mouse or screen: the remote with its own header, switch and bottom keys. Sub-pages use the app header. */
  protected readonly remote = computed(() =>
    ['/pc', '/pc/mouse', '/pc/tela'].includes(this.path()),
  );
  /** Media and Shortcuts wait in their own shape; the other sub-pages, as a list of rows. */
  protected readonly waitShape = computed(() =>
    this.path() === '/pc/midia' ? 'media' : this.path() === '/pc/atalhos' ? 'shortcuts' : null,
  );
  protected readonly screenReady = computed(
    () => this.access.allowed() && this.store.phase() === 'ready',
  );
  /** The phone lies sideways on the screen: the image takes the whole display (header and switch hide). */
  protected readonly landscape = computed(() => this.onScreen() && this.sideways());
  private readonly sideways = landscapeWatch(this.doc, inject(DestroyRef));
  protected readonly screenLayer = viewChild<ScreenPage>('screenLayer');
  /** On the screen the bottom keys start hidden every time; the arrow brings them back. */
  protected readonly keysHidden = signal(true);
  protected readonly switchAway = inject(PcSwitchAway);
  private readonly switchSlide = viewChild<ElementRef<HTMLElement>>('switchSlide');
  /** The height of the switch, measured as it leaves: the room the area takes. `null` until the first time. */
  protected readonly switchHeight = signal<number | null>(null);
  /** The focus of a keyboard is on the switch. */
  protected readonly switchFocused = signal(false);
  /** The page on the outlet needs the switch on show (it has a sheet of its own open). */
  private readonly pageNeedsSwitch = signal<(() => boolean) | null>(null);
  private readonly pageTyping = signal<(() => boolean) | null>(null);
  /** The phone keyboard types on the PC, in the tab on show: the switch and the bottom keys give their room. */
  private readonly phoneTyping = computed(() =>
    this.onScreen() ? this.screenTyping() : (this.pageTyping()?.() ?? false),
  );
  private readonly screenTyping = computed(() => this.screenLayer()?.typing() ?? false);
  /** Something other than the mouse is in use: the switch keeps its place whatever the fingers do. */
  private readonly switchNeeded = computed(
    () =>
      !this.screenReady() ||
      !this.store.canSend() ||
      this.landscape() ||
      this.switchFocused() ||
      this.menuOpen() ||
      this.powerOpen() ||
      this.pcsOpen() ||
      this.shortcutsOpen() ||
      this.padTipsOpen() ||
      this.settingsOpen() ||
      this.overPage() ||
      (this.onScreen()
        ? (this.screenLayer()?.needsSwitch() ?? true)
        : (this.pageNeedsSwitch()?.() ?? false)),
  );
  protected readonly menuOpen = signal(false);
  protected readonly powerOpen = signal(false);
  protected readonly pcsOpen = signal(false);
  /** The name of the PC in use (the person's, or the computer's); without one, "PC". */
  protected readonly title = computed(() => this.look.name() ?? $localize`:@@pc.header.title:PC`);
  /** The account has another PC to offer while this one is off. */
  protected readonly otherPc = computed(() =>
    hasOtherPc(this.availability.status()?.pcs ?? [], this.availability.inUse()),
  );
  /** Nothing is known about the name yet: the title keeps its place as a shape. */
  protected readonly titleWaiting = computed(
    () => this.store.phase() === 'loading' && this.look.name() === null,
  );
  protected readonly titleSize = computed<'short' | 'medium' | 'long'>(() => {
    const letters = this.title().length;
    if (letters <= TITLE_SHORT_MAX) return 'short';
    return letters <= TITLE_MEDIUM_MAX ? 'medium' : 'long';
  });
  protected readonly switchHint = $localize`:@@pc.header.switch:Ver seus PCs`;
  protected readonly shortcutsOpen = signal(false);
  protected readonly padTipsOpen = signal(false);
  protected readonly settingsOpen = signal(false);
  protected readonly mediaOpen = signal(false);
  protected readonly clipboardOpen = signal(false);
  /** Media or the clipboard is open over the page, with the notices inside it. */
  protected readonly overPage = computed(() => this.mediaOpen() || this.clipboardOpen());
  /** The bottom keys whose sheet, or the phone keyboard of the screen, is open now: they stay lit. */
  protected readonly openedKeys = computed<readonly PcBottomKey[]>(() => {
    const open: Readonly<Record<PcBottomKey, boolean>> = {
      keyboard: this.onScreen() && this.screenTyping(),
      shortcuts: this.shortcutsOpen(),
      media: this.mediaOpen(),
      clipboard: this.clipboardOpen(),
      gestures: this.padTipsOpen(),
    };
    return PC_ALL_KEYS.filter((key) => open[key]);
  });
  private readonly configuredKeys = inject(PC_BOTTOM_KEYS);
  private readonly tipsConfig = inject(SCREEN_TIPS_CONFIG);
  /** The configured bar, without the keys this PC or this app does not offer. */
  protected readonly bottomKeys = computed(() =>
    this.configuredKeys.filter((key) => this.offers(key)),
  );
  /** The first-visit dot goes on whichever entry (bar key or menu line) opens the guide. */
  private readonly tipsSeen = inject(PcScreenTipsSeen);
  protected readonly gesturesFresh = this.tipsSeen.fresh;
  protected readonly padTips = screenTips('pad', true, false);
  private readonly tours = inject(TourService);
  private readonly toursOn = inject(TOUR_CONFIG).enabled;
  private activePage: object | null = null;

  protected readonly menuHeading = $localize`:@@pc.menu.title:Mais opções`;
  protected readonly mediaHeading = PC_KEY_LOOK.media.label;
  protected readonly clipboardHeading = $localize`:@@pc.menu.clipboard:Área de Transferência`;
  protected readonly menuLook: Readonly<Record<PcMenuItem, { icon: PcIconName; label: string }>> = {
    keyboard: { icon: 'keyboard', label: PC_KEY_LOOK.keyboard.label },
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
  protected readonly menuItems = computed<readonly PcMenuItem[]>(() => {
    const items: PcMenuItem[] = PC_ALL_KEYS.filter(
      (item) => !this.bottomKeys().includes(item) && this.offers(item),
    );
    if (this.toursOn && this.store.phase() === 'ready') items.push('tour');
    items.push('apps');
    if (this.onScreen()) items.push('fullscreen');
    if (this.onScreen() && this.screenLayer()?.canReconnect()) items.push('reconnect');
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

  protected readonly dotPhase = computed(() => pcDotPhase(this.store.phase()));
  protected readonly statusLabel = computed(() =>
    pcStatusLabel(this.store.phase(), this.direct.mode()),
  );
  protected readonly statusHint = computed(() =>
    pcStatusHint(this.store.phase(), this.direct.mode()),
  );

  constructor() {
    const destroy = inject(DestroyRef);
    this.store.watch(destroy);
    // From here on the app learns how to turn on each PC it sees connected.
    inject(PhoneWake);
    // As teclas armadas valem só dentro do módulo: sair dele as solta (Win armado não pode esperar, invisível, a próxima tela).
    const armed = inject(PcArmed);
    destroy.onDestroy(() => armed.clear());
    afterNextRender(() => {
      const watch = watchAvailableHeight(this.doc, this.screen().nativeElement, (value, tabs) => {
        this.height.set(value);
        this.tabsHeight.set(tabs);
      });
      this.watch = watch;
      destroy.onDestroy(() => watch.stop());
    });
    // The PC lost the screen (capability withdrawn or permission revoked) while it stays connected: back to the mouse,
    // as when the route is entered without access.
    effect(() => {
      if (this.onScreen() && this.store.phase() === 'ready' && !this.access.allowed()) {
        untracked(() => {
          this.sharing.screenEnded();
          void this.router.navigateByUrl('/pc');
        });
      }
    });
    // The access to somebody else's PC ended: back to the remote, whatever was open.
    effect(() => {
      if (this.sharing.ended()?.what !== 'pc') return;
      untracked(() => {
        if (this.path() !== '/pc') void this.router.navigateByUrl('/pc');
      });
    });
    // Nor does a page stay open for what was not shared.
    effect(() => {
      if (this.sharing.inUse() === null) return;
      const path = this.path();
      const power = this.sharing.can('power');
      untracked(() => {
        if (!power) this.powerOpen.set(false);
        if (!power && path === POWER_PAGE) {
          void this.router.navigateByUrl('/pc', { replaceUrl: true });
        } else if (path === FILES_PAGE) void this.router.navigateByUrl('/pc');
      });
    });
    // Between the two tabs a button held on the PC stays held (the shortcuts of both let go of it); any other page lets go.
    effect(() => {
      if (this.remote() && this.store.phase() === 'ready') return;
      untracked(() => void this.store.release({ persistent: true }));
    });
    // A refusal on somebody else's PC may be its owner changing the access: the state is read again now, not at the next poll.
    effect(() => {
      const kind = this.store.notice()?.kind;
      if (kind !== 'forbidden' && kind !== 'not-found' && kind !== 'unavailable') return;
      untracked(() => {
        if (this.sharing.inUse() !== null) void this.store.refresh();
      });
    });
    effect(() => {
      const needed = this.switchNeeded();
      untracked(() => this.switchAway.hold(needed));
    });
    // On the screen the fingers move the mouse only with the touchpad on.
    effect(() => {
      const moves = !this.onScreen() || (this.screenLayer()?.padOn() ?? false);
      untracked(() => this.switchAway.allowMoves(moves));
    });
    effect(() => {
      const typing = this.phoneTyping();
      untracked(() => this.switchAway.typing(typing));
    });
    // The other tab starts with the switch in its place.
    effect(() => {
      this.onScreen();
      untracked(() => this.switchAway.reset());
    });
    effect(() => {
      if (!this.switchAway.away()) return;
      const height = this.switchSlide()?.nativeElement.getBoundingClientRect().height;
      if (height) untracked(() => this.switchHeight.set(height));
    });
    const show = () => this.switchAway.show();
    const onVisibility = () => {
      if (this.doc.visibilityState === 'hidden') show();
    };
    this.doc.addEventListener('visibilitychange', onVisibility);
    this.doc.defaultView?.addEventListener('pagehide', show);
    destroy.onDestroy(() => {
      this.doc.removeEventListener('visibilitychange', onVisibility);
      this.doc.defaultView?.removeEventListener('pagehide', show);
      this.switchAway.reset();
    });
    // Another PC: whatever was open was about the previous one.
    effect(() => {
      this.choice.scope();
      untracked(() => {
        for (const open of [
          this.menuOpen,
          this.powerOpen,
          this.shortcutsOpen,
          this.padTipsOpen,
          this.settingsOpen,
          this.mediaOpen,
          this.clipboardOpen,
        ]) {
          open.set(false);
        }
      });
    });
    // Without the PC these two have nothing to control: they leave with it, as their pages do.
    effect(() => {
      if (this.store.phase() === 'ready') return;
      untracked(() => {
        this.mediaOpen.set(false);
        this.clipboardOpen.set(false);
      });
    });
    // Every visit to the screen starts with the bottom keys out of the way.
    effect(() => {
      if (this.onScreen()) untracked(() => this.keysHidden.set(true));
    });
    // A tela do mouse puxa um pouco do respiro da página (margem negativa): ao entrar ou sair dela a conta se refaz.
    effect(() => {
      this.fill();
      untracked(() => afterNextRender(() => this.watch?.remeasure(), { injector: this.injector }));
    });
  }

  protected onActivate(page: object): void {
    this.activePage = page;
    this.fill.set('fillsScreen' in page && page.fillsScreen === true);
    this.pageTellsFailures.set('tellsFailures' in page && page.tellsFailures === true);
    const shown = 'toastShown' in page ? page.toastShown : null;
    this.pageToastShown.set(typeof shown === 'function' ? () => Boolean(shown()) : null);
    const needs = 'needsSwitch' in page ? page.needsSwitch : null;
    this.pageNeedsSwitch.set(typeof needs === 'function' ? () => Boolean(needs()) : null);
    const typing = 'typing' in page ? page.typing : null;
    this.pageTyping.set(typeof typing === 'function' ? () => Boolean(typing()) : null);
    if ('mediaAsked' in page) {
      (page as MousePage).mediaAsked.subscribe(() => this.mediaOpen.set(true));
    }
  }

  protected onDeactivate(): void {
    this.activePage = null;
    this.fill.set(false);
    this.pageToastShown.set(null);
    this.pageTellsFailures.set(false);
    this.pageNeedsSwitch.set(null);
    this.pageTyping.set(null);
  }

  /** Whoever gets to the switch without a finger (a keyboard, a screen reader) finds it in its place. */
  protected onSwitchFocus(event: FocusEvent): void {
    this.switchAway.show();
    this.switchFocused.set((event.target as Element).matches(':focus-visible'));
  }

  /**
   * A finger touched a bottom key. Only the keyboard key keeps the typing field alive through the blur that follows; the
   * keys that open a sheet or another page take the focus away on purpose, so holding it would leave a stale "typing" state.
   */
  protected press(key: PcBottomKey): void {
    if (key !== 'keyboard') return;
    // Off the screen the hidden screen layer is not the one typing: hold the visible page's field.
    if (this.onScreen()) this.screenLayer()?.holdKeyboard();
    else (this.activePage as { holdKeyboard?: () => void } | null)?.holdKeyboard?.();
  }

  /**
   * A bottom key: what it opens is always over the page, never another address. The keyboard opens inside this same tap (iOS
   * only opens it from a user gesture).
   */
  protected choose(key: PcBottomKey): void {
    switch (key) {
      case 'keyboard':
        if (this.onScreen()) this.screenLayer()?.toggleKeyboard();
        else (this.activePage as { openKeyboard?: () => void } | null)?.openKeyboard?.();
        return;
      case 'shortcuts':
        this.shortcutsOpen.set(true);
        return;
      case 'media':
        this.mediaOpen.set(true);
        return;
      case 'clipboard':
        this.clipboardOpen.set(true);
        return;
      case 'gestures':
        if (!this.tipsConfig.enabled) return;
        if (this.onScreen()) this.screenLayer()?.openTips();
        else {
          this.tipsSeen.markSeen();
          this.padTipsOpen.set(true);
        }
        return;
    }
  }

  /** The menu line has something this account has not seen yet. */
  protected isFresh(item: PcMenuItem): boolean {
    if (item === 'tour') return this.tours.unfinished(PC_TOUR);
    return item === 'gestures' && this.gesturesFresh();
  }

  protected runMenu(item: PcMenuItem): void {
    switch (item) {
      case 'tour':
        // The tour waits for the mouse, which is what it explains.
        this.tours.request(PC_TOUR);
        if (this.onScreen()) void this.router.navigateByUrl('/pc');
        return;
      case 'apps':
        void this.router.navigateByUrl('/pc/controles');
        return;
      case 'settings':
        this.settingsOpen.set(true);
        return;
      case 'fullscreen':
        this.screenLayer()?.toggleFullscreen();
        return;
      case 'reconnect':
        this.screenLayer()?.reconnect();
        return;
      default:
        this.choose(item);
    }
  }

  /** The state is being read again because the person asked. */
  protected readonly retrying = signal(false);

  protected async retry(): Promise<void> {
    if (this.retrying()) return;
    this.retrying.set(true);
    try {
      await this.store.refresh();
    } finally {
      this.retrying.set(false);
    }
  }

  protected canRetryDeviceApproval(kind: string): boolean {
    // Recusado não tem botão: o computador guarda o Não por uma hora, e pedir de novo antes disso não muda nada.
    return kind === 'device-pending' || kind === 'device-unknown';
  }

  protected retryDeviceApproval(): void {
    void this.store.requestApproval();
  }
}
