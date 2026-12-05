import { signal } from '@angular/core';
import { PcLiveKeyboard } from '../ui/live-keyboard';
import { type FullscreenMode } from '../ui/screen-controls';

interface WebkitFullscreenElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

interface WebkitFullscreenDocument {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
}

export class ScreenPageChrome {
  readonly fullscreen = signal<FullscreenMode>('off');

  constructor(
    private readonly doc: Document,
    private readonly shell: () => HTMLElement | undefined,
    private readonly keyboard: () => PcLiveKeyboard | undefined,
  ) {}

  toggleKeyboard(): void {
    const keyboard = this.keyboard();
    if (!keyboard) return;
    if (keyboard.active) keyboard.close();
    else keyboard.open();
  }

  holdKeyboard(): void {
    this.keyboard()?.holdFocus();
  }

  keepKeyboard(): void {
    this.keyboard()?.restore();
  }

  toggleFullscreen(): void {
    if (this.fullscreen() !== 'off') {
      this.leaveFullscreen();
      return;
    }
    const shell = this.shell() as (HTMLElement & WebkitFullscreenElement) | undefined;
    if (!shell) return;
    const request = shell.requestFullscreen ?? shell.webkitRequestFullscreen;
    const doc = this.doc as Document & WebkitFullscreenDocument;
    const enabled = doc.fullscreenEnabled ?? doc.webkitFullscreenEnabled;
    if (typeof request !== 'function' || enabled === false) {
      this.fullscreen.set('css');
      return;
    }
    this.fullscreen.set('api');
    const refused = () => {
      if (this.fullscreen() === 'api' && this.fullscreenElement() !== shell)
        this.fullscreen.set('css');
    };
    const granted = () => {
      if (this.fullscreen() !== 'api' && this.fullscreenElement() === shell)
        this.exitNativeFullscreen();
    };
    try {
      const result = request.call(shell);
      if (result && typeof result.then === 'function') result.then(granted, refused);
    } catch {
      refused();
    }
  }

  exitFullscreenOverlay(): void {
    const mode = this.fullscreen();
    if (mode === 'css') {
      this.fullscreen.set('off');
      return;
    }
    if (mode === 'api' && this.fullscreenElement() !== this.shell()) {
      this.fullscreen.set('off');
    }
  }

  syncFullscreenChange(): void {
    const element = this.fullscreenElement();
    const own = element !== null && element === this.shell();
    if (this.fullscreen() === 'api') {
      if (!own) this.fullscreen.set('off');
    } else if (own) {
      this.exitNativeFullscreen();
    }
  }

  leaveFullscreen(): void {
    const mode = this.fullscreen();
    this.fullscreen.set('off');
    if (mode !== 'api') return;
    const shell = this.shell();
    if (!shell || this.fullscreenElement() !== shell) return;
    this.exitNativeFullscreen();
  }

  private exitNativeFullscreen(): void {
    const doc = this.doc as Document & WebkitFullscreenDocument;
    const exit = doc.exitFullscreen ?? doc.webkitExitFullscreen;
    if (typeof exit !== 'function') return;
    try {
      const result = exit.call(doc);
      if (result && typeof result.then === 'function') result.then(undefined, () => undefined);
    } catch {
      // O navegador já saiu por conta própria.
    }
  }

  private fullscreenElement(): Element | null {
    const doc = this.doc as Document & WebkitFullscreenDocument;
    return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
  }
}
