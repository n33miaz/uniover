import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom, timeout } from 'rxjs';
import { problemOf } from '../../../core/auth/api-problem';
import type { components } from '../../../core/api/generated/schema';
import { APP_CONFIG } from '../../../core/config/app-config';

/** Above what the API waits: two times the PC to begin (30 s + 2 s each), and once to put (45 s). */
export const ACCESS_DEADLINES_MS = { begin: 75_000, put: 60_000 } as const;

/** Why a delivery did not begin, as the API says it. */
const BEGIN_STATUSES = [
  'already_allowed',
  'busy',
  'no_screen',
  'tv_not_selected',
  'drop_pending',
  'offline',
  'unsupported',
  'failed',
] as const;
/** How a delivery ended, as the API says it. */
const PUT_STATUSES = [
  'ok',
  'busy',
  'expired',
  'sealed_invalid',
  'tv_not_selected',
  'tv_unreachable',
  'tv_standby',
  'phone_permission_refused',
  'offline',
  'failed',
  'unknown',
] as const;

/** `gone`: the TV or the PC is no longer of the person. `limit`: too many requests. Nothing was sent to the PC. */
type Refusal = 'gone' | 'limit';
export type AccessBeginEnd = (typeof BEGIN_STATUSES)[number] | Refusal | 'no_answer';
export type AccessPutEnd = (typeof PUT_STATUSES)[number] | Refusal;

/** What the app needs to compute the code by itself and to seal. It lives only in the delivery that asked for it. */
export interface AccessOffer {
  readonly agentId: string;
  readonly tvId: string;
  readonly transferId: string;
  readonly publicKey: string;
}

/** `null`: no answer that says anything. */
export function refusalOf(error: unknown): Refusal | 'refused' | null {
  const problem = problemOf(error);
  if (!problem || problem.isNetwork || problem.status >= 500) return null;
  return problem.status === 404 ? 'gone' : problem.status === 429 ? 'limit' : 'refused';
}

/** The two routes that carry the permission of the phone to a PC (ADR 0062). Each call asks once and never fails. */
@Injectable({ providedIn: 'root' })
export class TvPhoneAccessApi {
  private readonly http = inject(HttpClient);

  async begin(tvId: string, agentSlug: string): Promise<AccessOffer | AccessBeginEnd> {
    try {
      const dto = await this.post<components['schemas']['BeginPhoneAccessResponse']>(
        tvId,
        '',
        { agentSlug },
        ACCESS_DEADLINES_MS.begin,
      );
      const { agentId, tvId: nearbyId, transferId, publicKey } = dto;
      if (dto.status === 'ok' && agentId && nearbyId && transferId && publicKey) {
        return { agentId, tvId: nearbyId, transferId, publicKey };
      }
      return BEGIN_STATUSES.find((status) => status === dto.status) ?? 'failed';
    } catch (error) {
      const refusal = refusalOf(error);
      return refusal === 'refused' ? 'failed' : (refusal ?? 'no_answer');
    }
  }

  /** Never repeated: without an answer that says so, the PC may have the permission. */
  async put(tvId: string, transferId: string, sealed: string): Promise<AccessPutEnd> {
    try {
      const { status: told } = await this.post<components['schemas']['PutPhoneAccessResponse']>(
        tvId,
        '/put',
        { transferId, sealed },
        ACCESS_DEADLINES_MS.put,
      );
      return PUT_STATUSES.find((status) => status === told) ?? 'unknown';
    } catch (error) {
      const refusal = refusalOf(error);
      return refusal === 'refused' ? 'sealed_invalid' : (refusal ?? 'unknown');
    }
  }

  private post<T>(tvId: string, path: string, body: object, ms: number): Promise<T> {
    const url = `${APP_CONFIG.apiBase}/v1/tv/tvs/${encodeURIComponent(tvId)}/phone-access${path}`;
    return firstValueFrom(this.http.post<T>(url, body).pipe(timeout(ms)));
  }
}
