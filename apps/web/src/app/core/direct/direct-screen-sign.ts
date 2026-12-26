import { Injectable } from '@angular/core';

/**
 * What the screen image, which travels on its own connection, and the direct channel under it tell each other: when the image
 * last brought bytes, the round trip the channel last measured, and whether the image outlives a channel that dropped.
 */
@Injectable({ providedIn: 'root' })
export class DirectScreenSign {
  private parentSessionId: string | null = null;
  private heardAt = 0;
  private droppedSessionId: string | null = null;
  /** The last round trip of the direct channel (ms); `null` without a channel. */
  rttMs: number | null = null;

  /** Bytes of the image arrived in the screen session carried by the channel `parentSessionId`. */
  heard(parentSessionId: string): void {
    this.parentSessionId = parentSessionId;
    this.heardAt = Date.now();
  }

  /** When the image under the channel `sessionId` last brought bytes (0: never). */
  lastHeard(sessionId: string | null): number {
    return sessionId !== null && sessionId === this.parentSessionId ? this.heardAt : 0;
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
