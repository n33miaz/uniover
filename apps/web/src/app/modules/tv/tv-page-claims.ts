import { Signal, computed, inject } from '@angular/core';
import { FULL_WIDTH_NOTICES } from '../../core/connectivity/full-width-notices';
import { SlowCommandWatch } from '../../core/connectivity/slow-command';
import { SessionNoticeState, sessionPendingText } from '../../core/session/session-notice-state';
import { TvAccess } from './data/tv-access';
import { tvShortName } from './data/tv-name';
import { NoticeContent, TvNoticeBoard } from './data/tv-notice-board';
import {
  noticeButton,
  noticeLabel,
  otherTvButtonName,
  otherTvDetail,
  pairingDetail,
  pcCodeDetail,
  pcCodeLabel,
  pcOfferDetail,
  pcOfferLabel,
  permissionOwnerDetail,
  slowDetail,
  toastLabel,
} from './data/tv-notice-texts';
import { TvPcOffer } from './data/tv-pc-offer';
import { TvPhoneAccess } from './data/tv-phone-access';
import { TvPrefs } from './data/tv-prefs';
import { TvRetry } from './data/tv-retry';
import {
  linkLabel,
  powerWaitText,
  turnOnText,
  unconfirmedLabel,
  unconfirmedText,
} from './data/tv-status';
import { TvStore } from './data/tv-store';
import { offersTurnOn } from './ui/power-sheet';

/** What the notices need to know about the page. */
export interface TvPageView {
  /** O estado que apaga o controle (PC desligado, sem rede, TV ligando) em uma frase; `null` nos outros. */
  readonly strip: Signal<string | null>;
  readonly noPcEver: Signal<boolean>;
  readonly unconfigured: Signal<boolean>;
  readonly notPaired: Signal<boolean>;
  readonly canPair: Signal<boolean>;
  /** No panel is open: the result of an action is for the page to tell. */
  readonly showToast: Signal<boolean>;
  readonly openPairing: () => void;
  /** The permission of the phone can go to a PC, and the person did not answer yet. */
  readonly offersPc: Signal<boolean>;
  readonly openPcAccess: () => void;
  /** The remote is on the screen, and the code of a PC can be asked for. */
  readonly takesCode: Signal<boolean>;
  readonly openPcCode: () => void;
}

/**
 * What the TV page itself has to say on the notice line: the state of the TV, another TV that answers, the missing
 * pairing, an action that failed, a command without an answer and a session still to confirm. `TvNoticeBoard` chooses which one shows.
 *
 * Created by the page, in its injection context.
 */
export class TvPageClaims {
  private readonly store = inject(TvStore);
  private readonly prefs = inject(TvPrefs);
  private readonly access = inject(TvAccess);
  /** A chave do aviso com o motivo dos botões apagados (TV sem resposta, falta a permissão…). */
  private readonly notices = inject(FULL_WIDTH_NOTICES);
  /** O "Tentar de Novo" (do aviso e das teclas com o PC desligado). */
  private readonly tries = inject(TvRetry);
  private readonly board = inject(TvNoticeBoard);
  private readonly pcOffer = inject(TvPcOffer);
  private readonly phoneAccess = inject(TvPhoneAccess);
  private readonly slowWatch = inject(SlowCommandWatch);
  private readonly sessionNotice = inject(SessionNoticeState);

  constructor(private readonly page: TvPageView) {}

  /**
   * "Tentar de Novo" para o agente fora do ar e para a leitura sem resposta: sem rede ou com o servidor acordando a tela já
   * volta sozinha.
   */
  private readonly canRetry = computed(() => {
    const status = this.store.status();
    return (
      status === 'agent-off' ||
      status === 'pc-off' ||
      status === 'unresponsive' ||
      status === 'tv-unreachable'
    );
  });

  /** O que falta é o "Permitir" na TV: a ação é fazer a TV mostrar o pedido, de quem controla. */
  private readonly canAskPermission = computed(
    () => this.store.status() === 'permission-needed' && this.access.control(),
  );

  /** O nome da TV que responde enquanto a em uso está fora, como aparece na folha de trocar de TV. */
  private readonly otherTvName = computed(() => {
    const tv = this.store.otherTv();
    return tv && (this.prefs.nameOf(tv) || tvShortName(tv, this.store.tvs() ?? []));
  });

  /** This account may turn the TV on, the TV needs it and the request has a way out. */
  private readonly turnsOn = computed(() => offersTurnOn(this.store, this.access));

  private readonly seemsOff = computed(
    () => this.store.status() === 'tv-off' || this.store.unconfirmed() || this.turnsOn(),
  );

  /** What there is to say about the TV as it is now: a state that dims the remote, the reason of the dimmed buttons or nothing. */
  private readonly stateNotice = computed<'strip' | 'reason' | null>(() => {
    if (!this.access.view() || this.page.noPcEver() || this.page.unconfigured()) {
      // Both need a TV to talk about.
      return null;
    }
    if (this.store.expectedPower()) return 'strip';
    if (this.page.strip() || this.seemsOff()) return 'strip';
    const some = this.access.control() || this.access.power() || this.access.launch();
    return this.notices.tvReasonRow && !this.page.notPaired() && some && this.store.disabledReason()
      ? 'reason'
      : null;
  });
  /** Another TV answers while the one in use is out of reach. */
  private readonly offeredTv = computed(() =>
    this.access.view() && !this.page.noPcEver() && !this.page.unconfigured()
      ? this.store.otherTv()
      : null,
  );
  private stateContent(): NoticeContent | null {
    const kind = this.stateNotice();
    if (kind === null) return null;
    const expected = this.store.expectedPower();
    if (expected) return this.expectedContent(expected);
    const unconfirmed = this.store.unconfirmed() ? unconfirmedText() : '';
    const detail = this.store.disabledReason() ?? this.page.strip() ?? unconfirmed;
    if (kind === 'reason') return this.reasonContent(detail);
    if (this.store.pcOff()) {
      return {
        level: 'action',
        label: noticeLabel('failed'),
        detail,
        busy: this.tries.retrying(),
        button: { text: noticeButton('retry'), run: () => this.tries.press() },
      };
    }
    if (this.seemsOff()) return this.offContent(detail);
    return this.store.status() === 'offline'
      ? { level: 'error', label: noticeLabel('offline'), detail }
      : { level: 'progress', label: noticeLabel('starting'), detail, busy: true };
  }

  /** The button stays in its place, where a second tap does nothing (`TvRetry.press`). */
  private expectedContent(expected: 'on' | 'off'): NoticeContent {
    return {
      level: 'progress',
      label: expected === 'on' ? noticeLabel('starting') : powerWaitText(expected),
      detail: powerWaitText(expected),
      busy: true,
      button:
        expected === 'on' && this.turnsOn()
          ? {
              text: noticeButton('turn-on'),
              name: turnOnText(),
              run: () => this.tries.press(),
            }
          : undefined,
    };
  }

  /** What is known of a TV to turn on: only a reading calls it off. */
  private offLabel(): string {
    const status = this.store.status();
    if (this.store.unconfirmed()) return unconfirmedLabel();
    if (status === 'hot') return linkLabel('tv_standby');
    return status !== 'tv-off' || this.store.unanswered()
      ? noticeLabel('silent')
      : linkLabel('tv_off');
  }

  /** Calm, in the green of the app: a TV that is off is no failure. One that went silent keeps its place among the notices. */
  private offContent(detail: string): NoticeContent {
    const turnsOn = this.turnsOn();
    const status = this.store.status();
    return {
      level: status === 'tv-off' || status === 'hot' ? 'info' : 'action',
      label: this.offLabel(),
      detail,
      busy: this.tries.retrying(),
      button: {
        text: noticeButton(turnsOn ? 'turn-on' : 'retry'),
        name: turnsOn ? turnOnText() : undefined,
        run: () => this.tries.press(),
      },
    };
  }

  private reasonContent(detail: string): NoticeContent {
    const status = this.store.status();
    if (status === 'permission-needed') {
      return this.canAskPermission()
        ? {
            level: 'action',
            label: noticeLabel('accept'),
            detail,
            button: { text: noticeButton('ask'), run: () => this.store.askPermission() },
          }
        : { level: 'error', label: noticeLabel('owner'), detail: permissionOwnerDetail() };
    }
    const silent = status === 'unresponsive' || status === 'tv-unreachable';
    const label = noticeLabel(silent ? 'silent' : 'failed');
    if (!this.canRetry()) return { level: 'error', label, detail };
    const retrying = this.tries.retrying();
    return {
      level: 'action',
      label,
      detail,
      busy: retrying,
      button: {
        text: noticeButton('retry'),
        disabled: retrying,
        run: () => void this.tries.run(),
      },
    };
  }

  /** Takes the page's places on the board while the page lives (call it where `inject` works). */
  claim(): void {
    this.board.host();
    this.board.claim('tv-state', () => this.stateContent());
    this.board.claim('other-tv', () => {
      const other = this.offeredTv();
      const name = this.otherTvName();
      if (!other || !name) return null;
      return {
        level: 'action',
        label: noticeLabel('other-tv'),
        detail: otherTvDetail(name),
        button: {
          text: noticeButton('use'),
          name: otherTvButtonName(name),
          run: () => this.store.selectTv(other.id),
        },
      };
    });
    this.board.claim('pairing', () => {
      if (
        !this.access.view() ||
        this.page.noPcEver() ||
        this.page.unconfigured() ||
        !this.page.notPaired()
      ) {
        return null;
      }
      const canPair = this.page.canPair();
      return {
        level: 'action',
        label: noticeLabel(canPair ? 'pair' : 'owner'),
        detail: pairingDetail(canPair),
        button: canPair
          ? { text: noticeButton('pair'), run: () => this.page.openPairing() }
          : undefined,
      };
    });
    this.board.claim('toast', () => {
      const notice = this.page.showToast() ? this.store.notice() : null;
      // What worked is already in front of the person: it is only spoken (`spoken` of the page).
      if (notice?.kind !== 'error') return null;
      return { level: 'error', label: noticeLabel(toastLabel(notice.text)), detail: notice.text };
    });
    // The code lasts minutes, so it is asked for at once. The offer is the calmest of all, and only the person sends it away.
    this.board.claim('pc-offer', () => {
      const code = this.page.takesCode() ? this.phoneAccess.asksCode() : null;
      if (code) {
        return {
          level: 'action',
          label: pcCodeLabel(),
          detail: pcCodeDetail(code.pc.name),
          button: { text: noticeButton('type'), run: () => this.page.openPcCode() },
          dismiss: () => this.phoneAccess.release(),
        };
      }
      const tv = this.page.offersPc() ? this.pcOffer.tv() : null;
      return (
        tv && {
          level: 'info',
          label: pcOfferLabel(),
          detail: pcOfferDetail(),
          button: { text: noticeButton('show'), run: () => this.page.openPcAccess() },
          dismiss: () => this.pcOffer.settle(tv.id),
        }
      );
    });
    this.board.claim('slow', () =>
      this.slowWatch.isSlow('tv')
        ? { level: 'error', label: noticeLabel('silent'), detail: slowDetail() }
        : null,
    );
    this.board.claim('session', () =>
      this.sessionNotice.due()
        ? { level: 'info', label: noticeLabel('session'), detail: sessionPendingText() }
        : null,
    );
  }
}
