import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { components } from '../../../core/api/generated/schema';
import { problemOf } from '../../../core/auth/api-problem';
import { PcHttp, pcUrl } from '../../../core/direct/pc-http';
import { type PcScope, readScopes } from './pc-scopes';

type Schemas = components['schemas'];
/** `null` when no computer of the account has its control on. */
type PcList = { readonly pcs?: readonly Partial<Schemas['PcSummary']>[] | null } | null;

/** A computer in the person's list, with what sharing says about it. */
export interface PcAccess {
  readonly id: string;
  readonly name: string;
  /** Somebody else's computer. An API from before the sharing never says so. */
  readonly shared: boolean;
  /** Who shared it; empty when it is the person's own, or when the API does not know the name. */
  readonly ownerName: string;
  /** The first instant without the access; nothing when it has no end. */
  readonly until?: string | undefined;
  /** What the person can do with it. It only limits a shared computer. */
  readonly scopes: readonly PcScope[];
}

export type PcAccepted = Omit<Schemas['PcShareAccepted'], 'scopes'> & {
  readonly scopes: readonly PcScope[];
};

/** The `pcs` of `/pc/status`; an entry with no id or no name is left out. */
export function parsePcAccess(body: PcList): readonly PcAccess[] {
  return (body?.pcs ?? []).flatMap((pc): PcAccess[] => {
    const { agentId: id, name, shared = false } = pc;
    const ownerName = (shared && pc.ownerName) || '';
    const until = pc.until ?? undefined;
    const scopes = readScopes(pc.scopes);
    return id && name ? [{ id, name, shared, ownerName, until, scopes }] : [];
  });
}

/**
 * The computers shared with this account. Its routes name the computer in the path, or none at all, so they never carry the
 * chosen one. The secret of a link only travels in the body.
 */
@Injectable({ providedIn: 'root' })
export class PcShareApi {
  private readonly http = inject(HttpClient);
  private readonly pcHttp = inject(PcHttp);

  async list(): Promise<readonly PcAccess[]> {
    return parsePcAccess(await firstValueFrom(this.pcHttp.get<PcList>('status', { pc: null })));
  }

  async accept(secret: string): Promise<PcAccepted> {
    const body: Schemas['AcceptPcShareLinkRequest'] = { secret };
    const { pcId, name, scopes } = await firstValueFrom(
      this.http.post<Schemas['PcShareAccepted']>(pcUrl('share-links/accept'), body),
    );
    return { pcId, name, scopes: readScopes(scopes) };
  }

  /** The person gives the computer back. Not having it any more is the same result. */
  async leave(id: string): Promise<void> {
    try {
      await firstValueFrom(this.http.delete(pcUrl(`pcs/${encodeURIComponent(id)}/membership`)));
    } catch (error) {
      if (problemOf(error)?.status !== 404) throw error;
    }
  }

  /** The API answers 404 to an account that names a computer it does not have. No answer proves nothing. */
  async isGone(id: string): Promise<boolean> {
    try {
      await firstValueFrom(this.pcHttp.get<unknown>('status', { pc: id }));
      return false;
    } catch (error) {
      return problemOf(error)?.status === 404;
    }
  }
}
