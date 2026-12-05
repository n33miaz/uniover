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
export const RENEW_MS = 75_000;
export const MAX_WIDTH = 1280;
export const MIN_WIDTH = 128;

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
  readonly parentSessionId: string;
  sessionId: string | null;
  painting: boolean;
  requested?: { readonly view: ScreenFrameView; readonly width: number };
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
  link: ScreenLink | null = null;
}
