import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { components } from '../../../core/api/generated/schema';
import type { PrelogonResultV1Body } from '../../../core/api/generated/agent/prelogon_result_v1';
import { problemOf } from '../../../core/auth/api-problem';
import { APP_CONFIG } from '../../../core/config/app-config';

const BASE = `${APP_CONFIG.apiBase}/v1/devices/agents`;

type OwnPc = components['schemas']['OwnAgentSummary'];

/** Local types: the generated HTTP client does not have these routes yet. */
export interface PrelogonSession {
  readonly sessionId: string;
  readonly sdp: string;
  /** What the first message of the channel presents (`prelogon.offer.v1`), when the server hands it over. */
  readonly token?: string;
}

/** The answer of the PC to the proof, as in `prelogon.result.v1`. */
export type PrelogonResult = Pick<PrelogonResultV1Body, 'accepted' | 'reason'>;

/** The connection setup before the first sign-in (ADR 0046). No call here has a place for typed text. */
@Injectable({ providedIn: 'root' })
export class PrelogonApi {
  private readonly http = inject(HttpClient);

  /** The PC among those this account paired; `null` when it is not one of them. */
  async own(id: string): Promise<OwnPc | null> {
    const pcs = await firstValueFrom(this.http.get<OwnPc[]>(`${BASE}/own`));
    return pcs.find((pc) => pc.id === id) ?? null;
  }

  /** Whether the PC takes a connection now; an unknown route or PC (404) is a no. */
  async available(id: string): Promise<boolean> {
    try {
      const dto = await firstValueFrom(
        this.http.get<{ available?: unknown } | null>(this.url(id, '')),
      );
      return dto?.available === true;
    } catch (error) {
      if (problemOf(error)?.status === 404) return false;
      throw error;
    }
  }

  async open(id: string, sdp: string): Promise<PrelogonSession> {
    const dto = await firstValueFrom(
      this.http.post<Partial<PrelogonSession> | null>(this.url(id, '/sessions'), { sdp }),
    );
    if (typeof dto?.sessionId !== 'string' || typeof dto.sdp !== 'string') {
      throw new Error('resposta da oferta fora do formato');
    }
    const { sessionId, sdp: answer, token } = dto;
    return { sessionId, sdp: answer, ...(typeof token === 'string' ? { token } : {}) };
  }

  /** Needs the passkey confirmation of `devices.pc-prelogon`. */
  approve(id: string, sessionId: string): Promise<PrelogonResult | null> {
    const path = `/sessions/${encodeURIComponent(sessionId)}/approval`;
    return firstValueFrom(this.http.post<PrelogonResult | null>(this.url(id, path), null));
  }

  private url(id: string, path: string): string {
    return `${BASE}/${encodeURIComponent(id)}/prelogon${path}`;
  }
}
