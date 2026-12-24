import { formatDate } from '@angular/common';
import { type Signal, type WritableSignal } from '@angular/core';
import { readUniOverFiles } from '../../../core/native/native-plugins';
import { type ScreenPhase } from '../data/screen-connection-state';

/** What saving the picture reads from the page and where it reports; each is read at the time of use. */
export interface ScreenSaveFrameSources {
  readonly phase: Signal<ScreenPhase>;
  readonly hasFrame: Signal<boolean>;
  /** The canvas the PC picture is painted on. */
  readonly canvas: () => HTMLCanvasElement | undefined;
  /** The notice line of the page: cleared when a save starts, set when it fails. */
  readonly notice: WritableSignal<string | null>;
  readonly download: (blob: Blob, filename: string) => void;
}

/** An older Android app has no file plugin, so a tap would save nothing there: no button. */
export function offersFrameSaving(isNativeShell: boolean, win: Window): boolean {
  return !isNativeShell || readUniOverFiles(win) !== null;
}

/** Saves the PC picture as painted on the canvas, at its own size: nothing is asked of the PC or the API. */
export class ScreenPageSaveFrame {
  constructor(private readonly sources: ScreenSaveFrameSources) {}

  save(): void {
    const canvas = this.sources.canvas();
    if (!canvas || this.sources.phase() !== 'live' || !this.sources.hasFrame()) return;
    this.sources.notice.set(null);
    const failed = () =>
      this.sources.notice.set(
        $localize`:@@pc.screen.save-image.failed:Não foi possível salvar a imagem.`,
      );
    const name = `uniover-tela-${formatDate(Date.now(), 'yyyy-MM-dd-HHmmss', 'en-US')}.png`;
    try {
      canvas.toBlob((blob) => {
        if (!blob) return failed();
        try {
          this.sources.download(blob, name);
        } catch {
          failed();
        }
      }, 'image/png');
    } catch {
      failed();
    }
  }
}
