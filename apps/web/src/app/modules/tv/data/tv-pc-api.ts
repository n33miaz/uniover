import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { timeout } from 'rxjs';
import type { components } from '../../../core/api/generated/schema';
import { problemOf } from '../../../core/auth/api-problem';
import { APP_CONFIG } from '../../../core/config/app-config';
import { TvJoined } from './tv-joined';

type Schemas = components['schemas'];

/** Longer than the API waits for the PC: a search and a switch, of 30 s each. */
const OPEN_MS = 70_000;

/** How the request to open a TV through its PC ended. `search`: there is no way by this route. */
export type PcOpenAnswer =
  | { readonly status: 'ok'; readonly tvId: string }
  | { readonly status: 'in_use'; readonly inUseTv: string }
  | { readonly status: 'not_found'; readonly pc: string }
  | { readonly status: 'failed' | 'search' };

/** Brings the PC of a TV of the account to that TV. */
@Injectable({ providedIn: 'root' })
export class TvPcApi {
  private readonly http = inject(HttpClient);
  private readonly joined = inject(TvJoined);

  /** Never fails: without a clear answer, trying again is safe. */
  async open(tvId: string, evenIfInUse: boolean): Promise<PcOpenAnswer> {
    const url = `${APP_CONFIG.apiBase}/v1/tv/tvs/${encodeURIComponent(tvId)}/open`;
    const body: Schemas['OpenTvRequest'] = evenIfInUse ? { evenIfInUse } : {};
    try {
      const request = this.http.post<Schemas['OpenTvResponse']>(url, body);
      return answerOf(await this.joined.send(request.pipe(timeout(OPEN_MS))));
    } catch (error) {
      return { status: problemOf(error)?.status === 404 ? 'search' : 'failed' };
    }
  }
}

function answerOf({ status, tvId, pc, inUseTv }: Schemas['OpenTvResponse']): PcOpenAnswer {
  if (status === 'ok' && tvId) return { status, tvId };
  if (status === 'in_use' && inUseTv) return { status, inUseTv };
  if (status === 'not_found' && pc) return { status, pc };
  return { status: ['ok', 'in_use', 'not_found', 'failed'].includes(status) ? 'failed' : 'search' };
}
