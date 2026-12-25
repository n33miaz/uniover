import { Injectable, Injector, effect, inject, untracked } from '@angular/core';
import { ConnectivityService } from '../../../core/connectivity/connectivity.service';

/** The waits between two requests about the same thing. */
@Injectable({ providedIn: 'root' })
export class PcFilesWait {
  private readonly connectivity = inject(ConnectivityService);
  private readonly injector = inject(Injector);

  /** Until the time passes, `gone` aborts or, for what `lost` its connection, the connection returns. Never rejects. */
  for(ms: number, gone: AbortSignal, lost: boolean): Promise<void> {
    if (gone.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const end = () => {
        clearTimeout(timer);
        watch?.destroy();
        gone.removeEventListener('abort', end);
        resolve();
      };
      const timer = setTimeout(end, ms);
      gone.addEventListener('abort', end);
      let away = false;
      const watch = lost
        ? effect(
            () => {
              if (this.connectivity.serverState() !== 'ok') away = true;
              else if (away) untracked(end);
            },
            { injector: this.injector },
          )
        : null;
    });
  }
}
