import type { Link } from './direct-link';

/** What ended a channel nobody asked to end: the first event this side saw. The agent only writes the ones it knows. */
export type DirectDropEvent =
  | 'input-close'
  | 'pointer-close'
  | 'connection-failed'
  | 'connection-closed'
  | 'disconnected'
  | 'stalled'
  | 'bye';

/**
 * Why the last channel ended without anyone asking, told to the agent on the next one for its log. Only fixed labels, times and
 * two booleans: never an address, an offer or anything of the person.
 */
export interface DirectDrop {
  readonly e: DirectDropEvent;
  /** `connectionState`, `iceConnectionState` and the state of SCTP. */
  readonly cs: string | null;
  readonly is: string | null;
  readonly ss: string | null;
  /** The last round trip and the time since the last message (ms). */
  readonly rtt: number | null;
  readonly ms: number;
  /** The page was on show, and the browser said it was online. */
  readonly vis: boolean;
  readonly on: boolean;
}

/** Reads the states now: the connection must not have been closed by this side yet. */
export function describeDrop(
  { connection }: Link,
  event: DirectDropEvent,
  rttMs: number | null,
  silentMs: number,
): DirectDrop {
  return {
    e: event,
    cs: connection.connectionState ?? null,
    is: connection.iceConnectionState ?? null,
    ss: connection.sctp?.state ?? null,
    rtt: rttMs,
    ms: Math.max(0, Math.round(silentMs)),
    vis: document.visibilityState !== 'hidden',
    on: navigator.onLine,
  };
}
