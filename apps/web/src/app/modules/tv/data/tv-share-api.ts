import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { components } from '../../../core/api/generated/schema';
import { APP_CONFIG } from '../../../core/config/app-config';

type Schemas = components['schemas'];
export type TvShareLink = Schemas['TvShareLinkSummary'];
export type TvShareLinkCreated = Schemas['TvShareLinkCreated'];
export type TvMember = Schemas['TvMemberName'];

const BASE = `${APP_CONFIG.apiBase}/v1/tv`;

/** Quem usa uma TV da conta e os links de uso único que a compartilham. O segredo de um link só viaja no corpo. */
@Injectable({ providedIn: 'root' })
export class TvShareApi {
  private readonly http = inject(HttpClient);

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

  /** Todas as contas da TV; a que o servidor não soube nomear vem com o nome vazio. */
  async members(tvId: string): Promise<readonly TvMember[]> {
    const { userIds, members } = await this.readMembers(tvId);
    const names = new Map(members.map((member) => [member.userId, member.displayName]));
    return userIds.map((userId) => ({ userId, displayName: names.get(userId) ?? '' }));
  }

  /** A rota troca a lista inteira: relê a de agora, para não desfazer a entrada de quem aceitou um link há pouco. */
  async removeMember(tvId: string, userId: string): Promise<void> {
    const { userIds } = await this.readMembers(tvId);
    const body: Schemas['UpdateTvMembersRequest'] = {
      userIds: userIds.filter((id) => id !== userId),
    };
    await firstValueFrom(this.http.put(`${tvUrl(tvId)}/members`, body));
  }

  private readMembers(tvId: string): Promise<Schemas['TvMembersResponse']> {
    return firstValueFrom(this.http.get<Schemas['TvMembersResponse']>(`${tvUrl(tvId)}/members`));
  }
}

function tvUrl(tvId: string): string {
  return `${BASE}/tvs/${encodeURIComponent(tvId)}`;
}
