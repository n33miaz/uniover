import { Injectable } from '@angular/core';

/**
 * What the screen image, which travels on its own connection, and the direct channel under it tell each other: when the image
 * last brought bytes, the round trip the channel last measured, whether the image outlives a channel that dropped, and which PC
 * the last two channels are of.
 */
@Injectable({ providedIn: 'root' })
export class DirectScreenSign {
  private parentSessionId: string | null = null;
  private heardAt = 0;
  /** When the phone last changed network (0: never): bytes from before it say nothing about the image now. */
  changedAt = 0;
  private viewer: object | null = null;
  private droppedSessionId: string | null = null;
  /** The channel that serves and the one before it, with the PC of each (`null`: the server did not say). */
  private channels: readonly { readonly sessionId: string; readonly agentId: string | null }[] = [];
  /** The last round trip of the direct channel (ms); `null` without a channel. */
  rttMs: number | null = null;

  /** The channel `sessionId`, with the PC `agentId`, took the place of the last one. */
  serves(sessionId: string, agentId: string | null): void {
    this.channels = [{ sessionId, agentId }, ...this.channels.slice(0, 1)];
  }

  /** Whether the two channels are of the same PC; `null` when the PC of one of them is not known. */
  samePc(sessionId: string, nextSessionId: string): boolean | null {
    const [before, next] = [sessionId, nextSessionId].map(
      (id) => this.channels.find((channel) => channel.sessionId === id)?.agentId ?? null,
    );
    return before === null || next === null ? null : before === next;
  }

  /** Bytes of the image arrived for `viewer` in the screen session carried by the channel `parentSessionId`. */
  heard(parentSessionId: string, viewer: object | null = null): void {
    this.parentSessionId = parentSessionId;
    this.viewer = viewer;
    this.heardAt = Date.now();
  }

  /** `viewer` closed on purpose: its image is over. What another viewer heard since then stays. */
  forget(viewer: object): void {
    if (viewer === this.viewer) this.heardAt = 0;
  }

  /** The phone changed network: only bytes that arrive from now on count. */
  networkChanged(): void {
    this.changedAt = Date.now();
  }

  /** When the image under the channel `sessionId` last brought bytes (0: never, or not since the network changed). */
  lastHeard(sessionId: string | null): number {
    const known = sessionId !== null && sessionId === this.parentSessionId;
    return known && this.heardAt > this.changedAt ? this.heardAt : 0;
  }

  /** The channel `sessionId` ended without an order, and the PC keeps the image under it for the next one. */
  outlive(sessionId: string): void {
    this.droppedSessionId = sessionId;
  }

  /** The image under the channel `sessionId` waits on the PC for the next channel. */
  outlives(sessionId: string): boolean {
    return sessionId === this.droppedSessionId;
  }
}
