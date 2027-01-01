import { DOCUMENT } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { SessionState } from '../../../../core/session/session-state';
import { phoneCommandFailure } from '../../data/transport/phone-errors';
import { LIVRE_AGENT_CODES, LIVRE_PHONE_CODES } from './livre-errors';
import { LocalFailure } from './livre-store-types';
import { type LivreConfig, parseLivreConfig } from './livre-types';

const KEY = 'uniover.tv.livre';

/** What this device keeps of TV Livre for one TV. The settings and the photo only for a TV the server does not know. */
interface Kept {
  readonly config?: unknown;
  /** A JPEG in base 64. */
  readonly photo?: string;
  /** This phone changed the home screen and knows how to give it back. */
  readonly changed?: boolean;
}

/** Per account and per TV, on this device. */
@Injectable({ providedIn: 'root' })
export class LivrePhoneStore {
  private readonly session = inject(SessionState);
  private readonly win = inject(DOCUMENT).defaultView;

  config(tvId: string): LivreConfig {
    return parseLivreConfig(this.read(tvId).config);
  }

  photo(tvId: string): string | null {
    return this.read(tvId).photo ?? null;
  }

  changed(tvId: string): boolean {
    return this.read(tvId).changed === true;
  }

  /** `undefined` erases a field. Fails when the device has no room, so nobody is told that it was kept. */
  keep(tvId: string, change: Kept): void {
    try {
      this.win!.localStorage.setItem(
        this.key(tvId),
        JSON.stringify({ ...this.read(tvId), ...change }),
      );
    } catch {
      throw new LocalFailure(
        $localize`:@@tv-livre.phone.no-room:Não deu para guardar neste celular.`,
      );
    }
  }

  /**
   * The TV `from` is now `to`: what is kept goes along, and each thing `to` already has stays. `false`: there was no room, and
   * both are as they were.
   */
  join(from: string, to: string): boolean {
    const own = this.read(from);
    if (Object.keys(own).length === 0) return true;
    const whole = { ...own, ...this.read(to) };
    if (this.put(to, whole)) {
      this.erase(from);
      return true;
    }
    // A photo may not fit twice.
    this.erase(from);
    if (this.put(to, whole)) return true;
    // It fit where it was a moment ago.
    this.put(from, own);
    return false;
  }

  private put(tvId: string, kept: Kept): boolean {
    try {
      this.keep(tvId, kept);
      return true;
    } catch {
      return false;
    }
  }

  private erase(tvId: string): void {
    try {
      this.win?.localStorage.removeItem(this.key(tvId));
    } catch {
      // Without storage there was nothing kept.
    }
  }

  private read(tvId: string): Kept {
    try {
      const kept: unknown = JSON.parse(this.win?.localStorage.getItem(this.key(tvId)) ?? '');
      return kept && typeof kept === 'object' ? kept : {};
    } catch {
      return {};
    }
  }

  private key(tvId: string): string {
    return [KEY, this.session.accountId() ?? '', tvId].map(encodeURIComponent).join('.');
  }
}

/** A refusal of the app in the shape of the API answers, which `describeLivreFailure` explains. */
export function phoneLivreFailure(code: string): HttpErrorResponse {
  if (code === 'busy') return new HttpErrorResponse({ status: 409 });
  const known = code === 'invalid' ? 'invalid_config' : code;
  return LIVRE_AGENT_CODES.includes(known) || LIVRE_PHONE_CODES.includes(known)
    ? new HttpErrorResponse({ status: 502, error: { agentError: known } })
    : phoneCommandFailure(known);
}

/** What the app has to say about a TCL, whose power key depends on its live TV app. */
export function phoneNotice(code: string | null | undefined): string | null {
  switch (code) {
    case 'tcl_restored':
      return $localize`:@@tv-livre.phone.tcl-restored:O app de TV ao vivo da TCL estava removido e a TV não desligava pelo controle. Restaurei o pacote com.tcl.tv; não o remova de novo.`;
    case 'tcl_missing':
      return $localize`:@@tv-livre.phone.tcl-missing:O app de TV ao vivo da TCL (com.tcl.tv) está removido e não consegui restaurá-lo: a TV pode não desligar pelo controle.`;
    default:
      return null;
  }
}

export async function blobToBase64(blob: Blob): Promise<string> {
  let binary = '';
  for (const byte of new Uint8Array(await blob.arrayBuffer())) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function base64ToBlob(base64: string): Blob {
  return new Blob([Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))], {
    type: 'image/jpeg',
  });
}
