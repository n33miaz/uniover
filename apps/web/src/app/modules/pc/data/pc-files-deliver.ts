import { DOCUMENT } from '@angular/common';
import { Injectable, inject } from '@angular/core';
import {
  BrowserFileDownload,
  NATIVE_SAVE_MAX_BYTES,
  NATIVE_SAVE_PIECES_MAX_BYTES,
  NATIVE_SAVE_TYPES,
  type SaveOptions,
} from '../../../core/download/browser-file-download';
import { readUniOverFiles, savesInPieces } from '../../../core/native/native-plugins';
import { NativeShell } from '../../../core/native/native-shell';
import type { PcFilesTrouble } from './pc-files-trouble';

export type { SaveOptions };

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

/**
 * How a handing over ended: the phone has the file; the person closed the share sheet, so it is only on the PC; or the
 * system only opens the share sheet from a tap, and the one of the person is too old by now.
 */
export type Delivered = 'kept' | 'closed' | 'tap';

/** The file is here and the phone did not keep it: only the person knows when it is worth trying again. */
export function saveTrouble(error: unknown): PcFilesTrouble {
  const full = (error as { code?: string } | null)?.code === 'full';
  return {
    kind: 'person',
    text: full
      ? $localize`:@@pc.files.phone-full:Falta espaço no celular. Libere espaço e tente de novo.`
      : $localize`:@@pc.files.not-saved:O celular não salvou o arquivo.`,
  };
}

/**
 * Hands a received file to the system. An Android app that saves in pieces puts it in Downloads; a browser and an older app
 * open the share sheet when it accepts the file, else save it.
 */
@Injectable({ providedIn: 'root' })
export class PcFilesDelivery {
  private readonly win = inject(DOCUMENT).defaultView;
  private readonly downloads = inject(BrowserFileDownload);
  private readonly inApp = inject(NativeShell).isNativeShell;
  private readonly maxInApp = inject(NATIVE_SAVE_MAX_BYTES);
  private readonly maxInPieces = inject(NATIVE_SAVE_PIECES_MAX_BYTES);

  /** The most this phone can save at once; 0 when an older Android app has no way to save a file. */
  get maxBytes(): number {
    if (!this.inApp) return Number.POSITIVE_INFINITY;
    if (this.inPieces()) return this.maxInPieces;
    return this.win && readUniOverFiles(this.win) ? this.maxInApp : 0;
  }

  /** Why this phone cannot receive a file with this name, or `null`: an older app takes only some types. */
  refusal(name: string): string | null {
    const type = typeOfName(name);
    if (!this.inApp || this.inPieces()) return null;
    if (this.maxBytes > 0 && NATIVE_SAVE_TYPES.includes(type)) return null;
    if (this.shares(new File([], name, { type }))) return null;
    return $localize`:@@pc.files.old-app:Atualize o app para trazer arquivos.`;
  }

  /** Rejects when the app did not save the file. */
  async deliver(file: File, options?: SaveOptions): Promise<Delivered> {
    if (!this.inPieces() && this.shares(file)) {
      try {
        await this.win!.navigator.share({ files: [file] });
        return 'kept';
      } catch (error) {
        const { name } = error as { name?: string };
        if (name === 'AbortError') return 'closed';
        if (name === 'NotAllowedError') return 'tap';
      }
    }
    await this.downloads.saveAndWait(file, file.name, options);
    return 'kept';
  }

  private shares(file: File): boolean {
    const nav = this.win?.navigator;
    return typeof nav?.canShare === 'function' && nav.canShare({ files: [file] });
  }

  private inPieces(): boolean {
    const files = this.inApp && this.win ? readUniOverFiles(this.win) : null;
    return files !== null && savesInPieces(files);
  }
}
