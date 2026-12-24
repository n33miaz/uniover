import { DOCUMENT, Injectable, computed, inject, signal } from '@angular/core';
import { readUniOverTv } from '../native-plugins';

/** The build (`versionCode`) of the installed Android app: two builds of one version have the same `x.y.z`. */
@Injectable({ providedIn: 'root' })
export class ShellBuild {
  private readonly build = signal<number | null | undefined>(undefined);

  /** `null` when the app does not tell it, which only an older one does; `undefined` while it did not answer. */
  readonly installed = this.build.asReadonly();
  /** The app that tells its build also hands the file of a new app to the browser of the phone. In the others that link does nothing. */
  readonly downloads = computed(() => typeof this.build() === 'number');

  constructor() {
    void this.ask(inject(DOCUMENT).defaultView);
  }

  private async ask(win: Window | null): Promise<void> {
    const info =
      win &&
      (await readUniOverTv(win)
        ?.info()
        .catch(() => null));
    this.build.set(info?.build ?? null);
  }
}
