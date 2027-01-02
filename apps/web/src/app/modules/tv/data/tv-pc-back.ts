import { Injectable } from '@angular/core';
import { Subject } from 'rxjs';

/**
 * The PC of the TV has just given a sign of life: the state arrived with it connected, or a command got through it. What was
 * on the screen only because the PC was away may leave.
 */
@Injectable({ providedIn: 'root' })
export class TvPcBack {
  private readonly signs = new Subject<void>();

  /** For who lives as long as the app: there is no way to stop listening. */
  listen(listener: () => void): void {
    this.signs.subscribe(listener);
  }

  tell(): void {
    this.signs.next();
  }
}
