import { signal } from '@angular/core';
import type { ScreenFailureCause } from './screen-failure';
import type {
  ScreenCursor,
  ScreenFrameLoop,
  ScreenMonitor,
  ScreenViewState,
  ScreenViewerFrameAssembler,
} from './screen-viewer';

export const START_TIMEOUT_MS = 20_000;
/** How long a session is good on the PC without another confirmation by the server. */
export const SESSION_LIMIT_MS = 90_000;
/** When the page asks for more time: early enough for a drop of the server of 30 s to end before the limit. */
export const EXTEND_MS = 45_000;
/** Wait before asking again when the server or the PC did not answer. */
export const EXTEND_RETRY_MS = 5_000;
/** Answers in a row that the session cannot be extended before the page counts on a new offer: one that just restarted learns of it in a moment. */
export const EXTEND_TRIES = 3;
/** The PC ends the process of a screen session this long after it opened, however many channels it went through. */
export const PROCESS_LIMIT_MS = 900_000;
/** The image of a session whose channel dropped still counts as arriving this long after its last bytes. */
export const IMAGE_SILENCE_MS = 4_500;
/** How often the image is looked at while the channel is away. */
export const IMAGE_CHECK_MS = 500;
/** Renewal with a new offer, for a server or a PC that cannot extend the session. */
export const RENEW_MS = 75_000;
export const LIMIT_MARGIN_MS = SESSION_LIMIT_MS - RENEW_MS;
/** Wait before another renewal: after one that failed with the session in use still alive, or with a finger on the image. */
export const RENEW_RETRY_MS = 3_000;
export const RENEW_TOUCH_WAIT_MS = 1_000;
/** How many times a touch in progress postpones the renewal: the PC ends the session at 90 s. */
export const RENEW_TOUCH_WAITS = 10;
/** How long the last image may wait for the new session once the one in use ended, before the page says it reconnects. */
export const RENEW_SWAP_LIMIT_MS = 8_000;
export const MAX_WIDTH = 1280;
export const MIN_WIDTH = 128;
/**
 * Waits between the automatic reopen attempts after the PC reported `locked` (lock screen, UAC or password prompt on the
 * Windows secure desktop). Each attempt starts a screen worker on the PC, so they back off; the last value repeats.
 */
export const LOCKED_RETRY_DELAYS_MS: readonly number[] = [3_000, 6_000, 12_000, 20_000];

/**
 * Waits between the automatic reconnect attempts after a dropped screen session (frame timeout, closed channel, failed
 * connection, direct channel back): the first is at once, then they back off; the last value repeats.
 */
export const RECONNECT_DELAYS_MS: readonly number[] = [
  0, 500, 1_000, 2_000, 4_000, 8_000, 15_000, 20_000,
];
/** How long the last image may wait under "Reconectando": then it gives way to the icon, and the attempts go on. */
export const RECONNECT_LIMIT_MS = 45_000;
/** Wait between the attempts after that, with no end, and between two requests for a direct channel that is away. */
export const QUIET_RETRY_MS = 20_000;
/** How long a tap refused by a session being replaced waits for the new one before it is given up. */
export const TAP_RESEND_LIMIT_MS = 3_000;
/** How long a hidden page keeps the screen session (frames paused) before closing it; back sooner, nothing reopens. */
export const HIDDEN_GRACE_MS = 30_000;

/** `stopped`: o dono parou o compartilhamento no PC; pedir de novo começa outra visualização. */
export type ScreenPhase =
  'idle' | 'connecting' | 'live' | 'paused' | 'locked' | 'stopped' | 'failed';

export interface ScreenFrameView {
  readonly monitor: ScreenMonitor;
  readonly layout: number | null;
}

export interface ScreenLink {
  readonly connection: RTCPeerConnection;
  readonly channel: RTCDataChannel;
  readonly assembler: ScreenViewerFrameAssembler;
  readonly loop: ScreenFrameLoop;
  /** The direct channel under it: after a drop the PC hands the session over to the next one. */
  parentSessionId: string;
  sessionId: string | null;
  /** When the PC took the offer, and when the session last brought bytes. */
  openedAt?: number;
  heardAt?: number;
  /** It went on under another channel at least once. */
  moved?: boolean;
  painting: boolean;
  /** The monitor to ask for when nothing is selected any more. */
  readonly preferredMonitorId: number | null;
  /** The PC ended it while its replacement opens: the last image stays. */
  ended?: boolean;
  /** Renewals postponed by a touch in progress. */
  touchWaits?: number;
  requested?: { readonly view: ScreenFrameView; readonly width: number; readonly base?: number };
  /** The sequence of the last image of this session that was drawn. */
  shown?: number;
  /** The server or the PC cannot extend this session: it is renewed with a new offer. */
  offerOnly?: boolean;
  /** Answers in a row that the session cannot be extended. */
  notExtended?: number;
  /** Less than `LIMIT_MARGIN_MS` is left of the time the server confirmed. */
  nearLimit?: boolean;
  /** Runs along the time the server confirmed. */
  limit?: ReturnType<typeof setTimeout>;
  watchdog?: ReturnType<typeof setTimeout>;
  renew?: ReturnType<typeof setTimeout>;
}

export class ScreenConnectionState {
  readonly phase = signal<ScreenPhase>('idle');
  readonly monitors = signal<readonly ScreenMonitor[]>([]);
  readonly monitorId = signal<number | null>(null);
  readonly layout = signal<number | null>(null);
  readonly painted = signal<ScreenFrameView | null>(null);
  readonly cursor = signal<ScreenCursor | null>(null);
  readonly viewState = signal<ScreenViewState>('ok');
  readonly hasFrame = signal(false);
  readonly failure = signal<ScreenFailureCause | null>(null);
  /** A dropped session is being replaced by itself: the last frame stays on screen with a small status. */
  readonly reconnecting = signal(false);
  /** The page reopens the screen by itself until the Windows secure desktop goes away. */
  readonly autoResume = signal(false);
  link: ScreenLink | null = null;
  /** The session that will replace `link` (or a quiet attempt): it takes over on its first message. */
  standby: ScreenLink | null = null;
  /** The session already replaced, closed once the new one painted. */
  retiring: ScreenLink | null = null;
}
