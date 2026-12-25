import { DOCUMENT } from '@angular/common';
import { ErrorHandler, Injectable, InjectionToken, inject } from '@angular/core';
import { UniOverFilesPlugin, readUniOverFiles, savesInPieces } from '../native/native-plugins';
import { readNativeShell } from '../native/native-shell';
import { QUEUE_RUNTIME } from '../offline-queue/queue-ports';

/** Alguns navegadores só iniciam o download depois do clique; o endereço precisa continuar disponível. */
const OBJECT_URL_LIFETIME_MS = 60_000;

/** Largest file handed to the Android app: it crosses the bridge as one base64 string. */
export const NATIVE_SAVE_MAX_BYTES = new InjectionToken<number>('NATIVE_SAVE_MAX_BYTES', {
  providedIn: 'root',
  factory: () => 20 * 1024 * 1024,
});

/** What `save` of the Android app accepts; apps/mobile/tests/file-rules.test.mjs compares it, and the two limits below. */
export const NATIVE_SAVE_TYPES: readonly string[] = [
  'application/json',
  'image/jpeg',
  'image/png',
  'image/webp',
  'text/csv',
];

/** One piece of a file on its way to an app that saves in pieces. */
export const NATIVE_SAVE_PIECE_BYTES = new InjectionToken<number>('NATIVE_SAVE_PIECE_BYTES', {
  providedIn: 'root',
  factory: () => 1024 * 1024,
});

/** Largest file that such an app saves. */
export const NATIVE_SAVE_PIECES_MAX_BYTES = new InjectionToken<number>(
  'NATIVE_SAVE_PIECES_MAX_BYTES',
  { providedIn: 'root', factory: () => 1024 * 1024 * 1024 },
);

export interface SaveOptions {
  readonly signal?: AbortSignal;
  /** The bytes the app wrote so far. Only an app that saves in pieces tells it. */
  readonly progress?: (bytes: number) => void;
}

@Injectable({ providedIn: 'root' })
export class BrowserFileDownload {
  private readonly doc = inject(DOCUMENT);
  private readonly runtime = inject(QUEUE_RUNTIME);
  private readonly errors = inject(ErrorHandler);
  private readonly maxNativeBytes = inject(NATIVE_SAVE_MAX_BYTES);
  private readonly pieceBytes = inject(NATIVE_SAVE_PIECE_BYTES);
  private readonly maxPiecesBytes = inject(NATIVE_SAVE_PIECES_MAX_BYTES);

  save(blob: Blob, filename: string): void {
    const win = this.doc.defaultView;
    if (!win) return;
    const files = readUniOverFiles(win);
    if (files && readNativeShell(win.navigator.userAgent)) {
      // Thrown here, before anything async, so the caller shows the same notice as for any failed export.
      if (blob.size > this.maxNativeBytes)
        throw new RangeError('File too large to save in the app');
      void this.saveInApp(files, blob, filename).catch((error) => this.errors.handleError(error));
      return;
    }
    const url = win.URL.createObjectURL(blob);
    const anchor = this.doc.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    this.doc.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    this.runtime.setTimeout(() => win.URL.revokeObjectURL(url), OBJECT_URL_LIFETIME_MS);
  }

  /**
   * As `save`, and ends with the result: in the app it resolves only when the file is saved, and rejects with the reason of
   * the app. A browser takes the download over and tells nothing, so there it resolves at once.
   */
  async saveAndWait(blob: Blob, filename: string, options: SaveOptions = {}): Promise<void> {
    const win = this.doc.defaultView;
    if (!win || !readNativeShell(win.navigator.userAgent)) return this.save(blob, filename);
    const files = readUniOverFiles(win);
    if (!files) throw new Error('This version of the app does not save files');
    const inPieces = savesInPieces(files);
    if (blob.size > (inPieces ? this.maxPiecesBytes : this.maxNativeBytes)) {
      throw new RangeError('File too large to save in the app');
    }
    if (inPieces) await this.saveInPieces(files, blob, filename, options);
    else await this.saveInApp(files, blob, filename);
  }

  /** A WebView ignores a blob download: the app writes the file and says whether it worked. */
  private async saveInApp(files: UniOverFilesPlugin, blob: Blob, filename: string): Promise<void> {
    await files.save({ name: filename, mimeType: blob.type, base64: await toBase64(blob) });
  }

  /** Each piece is read and sent only after the app wrote the one before. */
  private async saveInPieces(
    files: Required<UniOverFilesPlugin>,
    blob: Blob,
    filename: string,
    { signal, progress }: SaveOptions,
  ): Promise<void> {
    const { size, type } = blob;
    const { id } = await files.begin({ name: filename, mimeType: type, size });
    const goOn = () => {
      if (signal?.aborted) throw new DOMException('The save was cancelled.', 'AbortError');
    };
    try {
      progress?.(0);
      for (let index = 0; index * this.pieceBytes < size; index++) {
        goOn();
        const start = index * this.pieceBytes;
        const end = start + this.pieceBytes;
        await files.append({ id, index, base64: await toBase64(blob.slice(start, end)) });
        progress?.(Math.min(end, size));
      }
      goOn();
      await files.finish({ id });
    } catch (error) {
      // After a refusal the app has nothing left, and this changes nothing.
      await files.cancel({ id }).catch(() => undefined);
      throw error;
    }
  }
}

function toBase64(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(',', 2)[1] ?? '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
