import { DOCUMENT } from '@angular/common';
import { Injectable, inject } from '@angular/core';
import { TvSelection } from './tv-selection';

/** "Agora não" vale por este tempo, por TV, neste aparelho. */
export const ADB_DISMISS_MS = 24 * 60 * 60 * 1000;
/** Onde "Agora não" fica guardado (por TV): sobrevive a recarregar e a fechar o app. */
export const ADB_DISMISSED_KEY = 'uniover.tv.adb-permission.dismissed';

/** O "Agora não" da folha "Liberar na TV": guardado neste aparelho, por TV. */
@Injectable({ providedIn: 'root' })
export class TvAdbPermissionDismissal {
  private readonly doc = inject(DOCUMENT);
  private readonly selection = inject(TvSelection);

  /** "Agora não" ainda vale para esta TV (guardado no aparelho por 24 h)? */
  isActive(): boolean {
    try {
      const raw = this.doc.defaultView?.localStorage.getItem(ADB_DISMISSED_KEY);
      const stored: unknown = raw ? JSON.parse(raw) : {};
      const at = (stored as Record<string, unknown> | null)?.[this.key()];
      return typeof at === 'number' && Date.now() - at >= 0 && Date.now() - at < ADB_DISMISS_MS;
    } catch {
      return false;
    }
  }

  /** "Agora não" para esta TV, a partir de agora. */
  remember(): void {
    try {
      const storage = this.doc.defaultView?.localStorage;
      if (!storage) return;
      let stored: object = {};
      try {
        const parsed: unknown = JSON.parse(storage.getItem(ADB_DISMISSED_KEY) ?? '{}');
        if (parsed && typeof parsed === 'object') stored = parsed;
      } catch {
        // o que estava guardado não presta: recomeça
      }
      storage.setItem(ADB_DISMISSED_KEY, JSON.stringify({ ...stored, [this.key()]: Date.now() }));
    } catch {
      // sem armazenamento: o "Agora não" vale só até recarregar
    }
  }

  private key(): string {
    return this.selection.scope() ?? '_';
  }
}
