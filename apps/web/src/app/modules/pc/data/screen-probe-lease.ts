import { Injectable, signal } from '@angular/core';

/**
 * The PC keeps one screen session per phone: accepting a new one closes the previous. While the owner's latency probe
 * (Mouse, `?medirTela=1`) holds the screen, the warm screen layer steps aside and opens again when the probe ends.
 */
@Injectable({ providedIn: 'root' })
export class PcScreenProbeLease {
  private readonly held = signal(false);
  readonly probing = this.held.asReadonly();

  begin(): void {
    this.held.set(true);
  }

  end(): void {
    this.held.set(false);
  }
}
