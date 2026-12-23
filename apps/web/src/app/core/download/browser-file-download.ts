import { DOCUMENT } from '@angular/common';
import { ErrorHandler, Injectable, InjectionToken, inject } from '@angular/core';
import { UniOverFilesPlugin, readUniOverFiles } from '../native/native-plugins';
import { readNativeShell } from '../native/native-shell';
import { QUEUE_RUNTIME } from '../offline-queue/queue-ports';

/** Alguns navegadores só iniciam o download depois do clique; o endereço precisa continuar disponível. */
const OBJECT_URL_LIFETIME_MS = 60_000;

/** Largest file handed to the Android app: it crosses the bridge as one base64 string. */
export const NATIVE_SAVE_MAX_BYTES = new InjectionToken<number>('NATIVE_SAVE_MAX_BYTES', {
  providedIn: 'root',
  factory: () => 20 * 1024 * 1024,
});

@Injectable({ providedIn: 'root' })
export class BrowserFileDownload {
  private readonly doc = inject(DOCUMENT);
  private readonly runtime = inject(QUEUE_RUNTIME);
  private readonly errors = inject(ErrorHandler);
  private readonly maxNativeBytes = inject(NATIVE_SAVE_MAX_BYTES);

  save(blob: Blob, filename: string): void {
    const win = this.doc.defaultView;
    if (!win) return;
    const files = readUniOverFiles(win);
    if (files && readNativeShell(win.navigator.userAgent)) {
      // Thrown here, before anything async, so the caller shows the same notice as for any failed export.
      if (blob.size > this.maxNativeBytes) throw new RangeError('File too large to save in the app');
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

  /** A WebView ignores a blob download: the app writes the file and says whether it worked. */
  private async saveInApp(files: UniOverFilesPlugin, blob: Blob, filename: string): Promise<void> {
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve((reader.result as string).split(',', 2)[1] ?? '');
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
    await files.save({ name: filename, mimeType: blob.type, base64 });
  }
}
