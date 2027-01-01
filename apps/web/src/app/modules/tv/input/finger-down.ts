import { DOCUMENT } from '@angular/common';
import { DestroyRef, inject } from '@angular/core';
import { registerUnsavedWork } from '../../../core/pwa/unsaved-work';

/** The repetition of a key has no limit of its own, so a press whose end never arrives stops counting after this. */
export const FINGER_DOWN_MAX_MS = 60_000;

/**
 * While a finger is down on a control of the remote, a new version of the app waits: between two sends of a held key
 * nothing else says that the remote is in use. Create it in the injection context of the control.
 */
export class FingerDown {
  private readonly doc = inject(DOCUMENT);
  private since: number | null = null;

  constructor() {
    registerUnsavedWork(
      () => this.since !== null && Date.now() - this.since < FINGER_DOWN_MAX_MS,
      'live',
    );
    inject(DestroyRef).onDestroy(() => this.end());
  }

  begin(): void {
    this.since = Date.now();
    this.doc.addEventListener('visibilitychange', this.onVisibility);
    this.doc.defaultView?.addEventListener('pagehide', this.onPageHide);
  }

  end(): void {
    this.since = null;
    this.doc.removeEventListener('visibilitychange', this.onVisibility);
    this.doc.defaultView?.removeEventListener('pagehide', this.onPageHide);
  }

  /** The system may suspend a hidden page without ever delivering the release of the finger. */
  private readonly onVisibility = () => {
    if (this.doc.visibilityState === 'hidden') this.end();
  };
  private readonly onPageHide = () => this.end();
}
