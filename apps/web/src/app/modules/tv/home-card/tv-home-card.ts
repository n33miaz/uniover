import {
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { ConnectivityService } from '../../../core/connectivity/connectivity.service';
import { SlowCommandWatch } from '../../../core/connectivity/slow-command';
import { HomeStatusPort } from '../../../core/status/home-status.port';
import { PressFx } from '../../../shared/ui/press-fx';
import { StatusDot } from '../../../shared/ui/status-dot';
import { TvIcon } from '../../../shared/ui/tv-icon';
import { TvAccess } from '../data/tv-access';
import { noticeButton, noticeLabel, slowDetail, toastLabel } from '../data/tv-notice-texts';
import { TvPcOpen } from '../data/tv-pc-open';
import { TvPrefs } from '../data/tv-prefs';
import { TvRetry } from '../data/tv-retry';
import {
  deriveIndicator,
  indicatorPhase,
  indicatorText,
  linkLabel,
  powerWaitText,
  turnOnText,
} from '../data/tv-status';
import { TvStore, tvOffText } from '../data/tv-store';
import { TvVolumeView } from '../data/tv-volume-view';
import { KeyButton } from '../input/key-button';
import { PcOffPress } from '../input/pc-off-press';
import { PowerSheet, offersTurnOn, showsSleep } from '../ui/power-sheet';
import { TvPanel } from '../ui/tv-panel';
import { TvSwitcher } from '../ui/tv-switcher';

/** What the card draws under the name of the TV. */
type View =
  | 'waiting'
  | 'no-network'
  | 'no-service'
  | 'no-access'
  | 'no-tv'
  | 'off'
  | 'permission'
  | 'away'
  | 'silent'
  | 'watch'
  | 'keys';

/**
 * The controls of the TV inside its large card of the home: the name, with the way to change the TV, the power, the volume
 * and "Início". Everything is of the remote: the store, the keys, the power window and the list of TVs. What needs more than
 * that (pairing, connecting, choosing a computer) is in the module, and the card only says what is missing.
 *
 * It stays drawn when another card comes, so the TV is only followed while `current` says that this is the card in front.
 */
@Component({
  selector: 'app-tv-home-card',
  imports: [
    KeyButton,
    NgTemplateOutlet,
    PcOffPress,
    PowerSheet,
    PressFx,
    StatusDot,
    TvIcon,
    TvPanel,
    TvSwitcher,
  ],
  templateUrl: './tv-home-card.html',
  styleUrl: './tv-home-card.css',
})
export class TvHomeCard {
  /** This is the card in front. The home tells it. */
  readonly current = input(false);

  protected readonly store = inject(TvStore);
  protected readonly prefs = inject(TvPrefs);
  protected readonly volume = new TvVolumeView();
  private readonly access = inject(TvAccess);
  private readonly tries = inject(TvRetry);
  private readonly pcOpen = inject(TvPcOpen);
  private readonly home = inject(HomeStatusPort).status;
  private readonly connectivity = inject(ConnectivityService);
  private readonly slow = inject(SlowCommandWatch);

  protected readonly switchTitle = $localize`:@@tv.switch.title:Escolher a TV`;
  protected readonly switchOpen = signal(false);
  /** The name that opened the list: the focus goes back to it. */
  protected readonly switchOpener = signal<HTMLElement | null>(null);
  protected readonly powerOpen = signal(false);
  private readonly powerSheet = viewChild(PowerSheet);

  private readonly turnsOn = computed(() => offersTurnOn(this.store, this.access));
  /** A request to turn the TV on, or a new try, that has no answer yet. Turning on does not wait for a reading. */
  protected readonly busy = computed(
    () => this.store.expectedPower() === 'on' || (this.tries.retrying() && !this.turnsOn()),
  );

  protected readonly view = computed<View>(() => {
    if (!this.access.view()) return 'no-access';
    const status = this.store.status();
    // A phone that controls the TV by itself needs neither the internet nor the service.
    if (!this.store.byPhone() || status === 'offline') {
      if (!this.connectivity.online()) return 'no-network';
      if (status === 'offline' || this.home().serviceDown) return 'no-service';
    }
    if (this.store.tvs()?.length === 0 || status === 'unconfigured') return 'no-tv';
    // A TV that answers without saying that it is on takes the keys, as in the remote.
    const asleep = this.turnsOn() && !this.store.unconfirmed();
    if (this.store.expectedPower() === 'on' || asleep) return 'off';
    switch (status) {
      case 'loading':
        return this.store.selectedTv() ? this.keys() : 'waiting';
      case 'tv-off':
      case 'tv-unreachable':
        return 'off';
      case 'permission-needed':
        return 'permission';
      case 'app-only':
      case 'app-unpaired':
      case 'not-paired':
        return 'away';
      case 'pc-off':
      case 'agent-off':
      case 'unresponsive':
        return 'silent';
      default:
        return this.keys();
    }
  });
  private keys(): View {
    return this.access.control() ? 'keys' : 'watch';
  }

  /** There is a TV to name. Its state may come before the list tells the name: the place of the name is already there. */
  protected readonly named = computed(() => {
    const view = this.view();
    if (view === 'waiting' || view === 'no-access' || view === 'no-tv') return false;
    const nobodyTells = view === 'no-network' || view === 'no-service';
    return !nobodyTells || this.store.selectedTv() !== null;
  });

  private readonly standby = computed(
    () =>
      this.view() === 'off' && this.store.status() === 'hot' && this.store.expectedPower() === null,
  );
  /** The state in the words of the dot of the remote. */
  private readonly indicator = computed(() => {
    const turningOn = this.store.expectedPower() === 'on';
    if (!turningOn && this.store.unconfirmed()) return 'unconfirmed';
    // In standby the TV answers, but it is off.
    const status = this.standby() ? 'tv-off' : this.store.status();
    return deriveIndicator(turningOn ? 'tv-waking' : status, this.store.watchdog()?.kind ?? null);
  });
  protected readonly phase = computed(() =>
    this.view() === 'no-service' ? 'offline' : indicatorPhase(this.indicator()),
  );
  /** An action that failed, or that has no answer for too long, comes before the state. */
  private readonly trouble = computed(() => {
    const notice = this.store.notice();
    if (notice?.kind === 'error') {
      return { label: noticeLabel(toastLabel(notice.text)), detail: notice.text };
    }
    return this.slow.isSlow('tv') ? { label: noticeLabel('silent'), detail: slowDetail() } : null;
  });
  /** Above this many letters the name takes smaller ones and more lines. */
  protected readonly longName = computed(() => this.prefs.title().length > 18);
  protected readonly line = computed(() => {
    const expected = this.store.expectedPower();
    const view = this.view();
    if (view === 'no-service') return noticeLabel('offline');
    if (view === 'no-network') return this.textOf('offline');
    const trouble = this.trouble();
    if (trouble) return trouble.label;
    if (expected) return powerWaitText(expected);
    // The remote has a page for each of these, with this title.
    const status = this.store.status();
    if (status === 'app-unpaired') return $localize`:@@tv.app-only.pair-title:Falta parear`;
    if (status === 'app-only') {
      return this.store.selectedTv()?.away
        ? $localize`:@@tv.away.title:PC em outra TV`
        : $localize`:@@tv.app-only.title:Só pelo app Android`;
    }
    return this.standby() ? linkLabel('tv_standby') : this.textOf(this.indicator());
  });
  private textOf(indicator: Parameters<typeof indicatorText>[0]): string {
    return indicatorText(
      indicator,
      this.store.hibernateMinutes,
      this.access.control(),
      // "PC Desligado": since when does not fit here, and the remote tells it.
      null,
      this.store.canTurnOn(),
      this.store.unanswered(),
    ).title;
  }

  /** For screen readers: how an action ended, which the eye sees in the line under the name. */
  protected readonly spoken = computed(
    () => this.trouble()?.detail ?? this.store.notice()?.text ?? '',
  );

  /** One calm sentence, in the forms without keys. */
  protected readonly sentence = computed<string | null>(() => {
    switch (this.view()) {
      case 'no-network':
        return $localize`:@@tv.home.no-network:Este aparelho está sem internet. Os controles voltam com a conexão.`;
      case 'no-service':
        return $localize`:@@tv.home.no-service:Sem conexão com o servidor. Os controles voltam quando ele responder.`;
      case 'no-access':
        return $localize`:@@tv.no-access:Esta conta não tem acesso à TV.`;
      case 'no-tv':
        return $localize`:@@tv.home.no-tv:Nenhuma TV conectada ainda. Abra a TV para conectar a primeira.`;
      case 'watch':
        return $localize`:@@tv.view-only.message:Você pode ver a TV, mas não controlá-la.`;
      case 'off':
        if (this.store.expectedPower() === 'on') {
          return $localize`:@@tv.home.turning-on:A TV pode levar alguns segundos para responder.`;
        }
        if (this.standby()) return $localize`:@@tv.home.standby:A TV está em espera.`;
        // No word about the computer: what does not answer is the TV.
        return this.store.status() === 'tv-unreachable'
          ? tvOffText()
          : (this.store.disabledReason() ?? tvOffText());
      case 'silent':
        return this.store.status() === 'unresponsive'
          ? this.store.disabledReason()
          : $localize`:@@tv.home.no-computer:O computador da TV está sem conexão.`;
      case 'permission':
      case 'away':
        return this.store.disabledReason();
      default:
        return null;
    }
  });
  /** The one action of a form without keys, for whoever may ask for it; the others come back by themselves. */
  protected readonly action = computed<{ text: string; power: boolean; run: () => void } | null>(
    () => {
      if (!this.access.control()) return null;
      const view = this.view();
      const again = () => this.tries.press();
      if (view === 'permission') {
        return { text: noticeButton('ask'), power: false, run: () => this.store.askPermission() };
      }
      if (view === 'off' && (this.turnsOn() || this.store.expectedPower() === 'on')) {
        return { text: turnOnText(), power: true, run: again };
      }
      return view === 'off' || view === 'silent'
        ? { text: $localize`:@@tv.indicator.retry:Tentar de Novo`, power: false, run: again }
        : null;
    },
  );

  /** The power key: the window of the remote, or turning on a TV that did not confirm that it is. */
  protected readonly power = computed(() => {
    const view = this.view();
    if (view !== 'keys' && view !== 'watch') return false;
    const sleeps = this.access.control() && showsSleep(this.store.selectedTv()?.kind);
    return this.access.power() || sleeps;
  });
  protected readonly powerEnabled = computed(() => this.store.canSend() || this.turnsOn());
  protected readonly powerLabel = computed(() => {
    const expected = this.store.expectedPower();
    if (expected) return powerWaitText(expected);
    if (this.turnsOn()) return turnOnText();
    return this.access.power()
      ? $localize`:@@tv.power.label:Desligar a TV`
      : $localize`:@@tv.power.label-sleep:Apagar a tela da TV`;
  });

  constructor() {
    this.pcOpen.start();
    let following = false;
    // Taken before the first effect runs: a card that is not in front asks the server for nothing.
    let letPrefs: (() => void) | null = this.prefs.hold();
    const leave = () => {
      if (following) this.store.release();
      following = false;
    };
    effect(() => {
      const current = this.current();
      untracked(() => {
        if (!current) {
          this.switchOpen.set(false);
          this.powerOpen.set(false);
          letPrefs ??= this.prefs.hold();
          return leave();
        }
        letPrefs?.();
        letPrefs = null;
        if (!following) this.store.start();
        following = true;
      });
    });
    inject(DestroyRef).onDestroy(() => {
      leave();
      letPrefs?.();
    });
    // What the person may no longer do closes, as in the remote.
    effect(() => {
      if (!this.store.multiple()) this.switchOpen.set(false);
      // A change of state may take the key away while the window still has an answer to give.
      const allowed = this.access.power() || this.access.control();
      if (!this.power() && !(allowed && this.powerSheet()?.holding())) this.powerOpen.set(false);
    });
  }

  protected openSwitch(opener: HTMLElement): void {
    this.switchOpener.set(opener);
    this.switchOpen.set(true);
  }

  protected pick(id: string, sheet: TvPanel): void {
    this.pcOpen.choose(id);
    sheet.close();
  }

  protected act(): void {
    if (!this.busy()) this.action()?.run();
  }

  protected openPower(): void {
    if (!this.store.expectedPower()) this.powerOpen.set(true);
  }
}
