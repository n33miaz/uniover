import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { components } from '../../../core/api/generated/schema';
import { APP_CONFIG } from '../../../core/config/app-config';
import { TvPeople, TvPeopleChanges } from '../../../core/tv-people/tv-people';

type Schemas = components['schemas'];
export type TvShareLink = Schemas['TvShareLinkSummary'];
export type TvShareLinkCreated = Schemas['TvShareLinkCreated'];

const BASE = `${APP_CONFIG.apiBase}/v1/tv`;

/** Os links de uso único que compartilham uma TV da conta. O segredo de um link só viaja no corpo. */
@Injectable({ providedIn: 'root' })
export class TvShareApi {
  private readonly http = inject(HttpClient);
  private readonly tvPeople = inject(TvPeople);

  // Quem usa a TV mora no `TvPeople`; as telas da TV chegam a ele por aqui.
  readonly people = (tvId: string) => this.tvPeople.people(tvId);
  /** Há mais alguém com conta ativa além do administrador. */
  readonly hasPeople = async () => (await this.tvPeople.people(null)).length > 0;
  readonly changeMembers = (tvId: string, changes: TvPeopleChanges) =>
    this.tvPeople.change(tvId, changes);

  async links(tvId: string): Promise<readonly TvShareLink[]> {
    const list = await firstValueFrom(
      this.http.get<Schemas['TvShareLinkList']>(`${tvUrl(tvId)}/share-links`),
    );
    return list.items;
  }

  /** O segredo vem só nesta resposta. */
  createLink(tvId: string): Promise<TvShareLinkCreated> {
    return firstValueFrom(this.http.post<TvShareLinkCreated>(`${tvUrl(tvId)}/share-links`, null));
  }

  async revokeLink(tvId: string, linkId: string): Promise<void> {
    await firstValueFrom(
      this.http.delete(`${tvUrl(tvId)}/share-links/${encodeURIComponent(linkId)}`),
    );
  }

  accept(secret: string): Promise<Schemas['TvShareAccepted']> {
    const body: Schemas['AcceptTvShareLinkRequest'] = { secret };
    return firstValueFrom(
      this.http.post<Schemas['TvShareAccepted']>(`${BASE}/share-links/accept`, body),
    );
  }
}

function tvUrl(tvId: string): string {
  return `${BASE}/tvs/${encodeURIComponent(tvId)}`;
}
