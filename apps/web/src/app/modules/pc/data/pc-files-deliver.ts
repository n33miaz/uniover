import { DOCUMENT } from '@angular/common';
import { Injectable, inject } from '@angular/core';
import {
  BrowserFileDownload,
  NATIVE_SAVE_MAX_BYTES,
} from '../../../core/download/browser-file-download';
import { readUniOverFiles } from '../../../core/native/native-plugins';
import { NativeShell } from '../../../core/native/native-shell';

/** The share sheet of some browsers refuses a file with no type. */
const TYPES: Readonly<Record<string, string>> = {
  csv: 'text/csv',
  gif: 'image/gif',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  json: 'application/json',
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
  pdf: 'application/pdf',
  png: 'image/png',
  txt: 'text/plain',
  webp: 'image/webp',
};

export function typeOfName(name: string): string {
  const extension = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  return TYPES[extension] ?? 'application/octet-stream';
}

/** Hands a received file to the system: the share sheet when it accepts the file, else a download. */
@Injectable({ providedIn: 'root' })
export class PcFilesDelivery {
  private readonly win = inject(DOCUMENT).defaultView;
  private readonly downloads = inject(BrowserFileDownload);
  private readonly inApp = inject(NativeShell).isNativeShell;
  private readonly maxInApp = inject(NATIVE_SAVE_MAX_BYTES);

  /** The most this phone can save at once; 0 when an older Android app has no way to save a file. */
  get maxBytes(): number {
    if (!this.inApp) return Number.POSITIVE_INFINITY;
    return this.win && readUniOverFiles(this.win) ? this.maxInApp : 0;
  }

  /** `false`: the system only opens the share sheet from a tap, and the one of the person is too old by now. */
  async deliver(file: File): Promise<boolean> {
    const nav = this.win?.navigator;
    const data = { files: [file] };
    if (nav && typeof nav.canShare === 'function' && nav.canShare(data)) {
      try {
        await nav.share(data);
        return true;
      } catch (error) {
        const { name } = error as { name?: string };
        // The person saw the sheet and closed it; the file is still on the PC.
        if (name === 'AbortError') return true;
        if (name === 'NotAllowedError') return false;
      }
    }
    this.downloads.save(file, file.name);
    return true;
  }
}
