import { DOCUMENT, Injectable, inject } from '@angular/core';

/** The Android app's WebView appends ` UniOverApp/<x.y.z>` to its user agent; nothing else tells it apart. */
const SHELL_TOKEN = /(?:^|\s)UniOverApp\/(\d+\.\d+\.\d+)(?=\s|$)/;

/** The app shell that the user agent declares, or `null` in a browser or in the installed web app. */
export function readNativeShell(userAgent: string): { version: string } | null {
  const match = SHELL_TOKEN.exec(userAgent);
  return match ? { version: match[1] } : null;
}

@Injectable({ providedIn: 'root' })
export class NativeShell {
  private readonly shell = readNativeShell(
    inject(DOCUMENT).defaultView?.navigator.userAgent ?? '',
  );

  readonly isNativeShell = this.shell !== null;
  readonly shellVersion = this.shell?.version ?? null;
}
