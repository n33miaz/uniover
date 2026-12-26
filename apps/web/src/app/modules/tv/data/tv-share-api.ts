import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { components } from '../../../core/api/generated/schema';
import { AuthApi, GuestSummary } from '../../../core/auth/auth-api';
import { AuthService } from '../../../core/auth/auth.service';
import { APP_CONFIG } from '../../../core/config/app-config';
import { SessionState } from '../../../core/session/session-state';

type Schemas = components['schemas'];
export type TvShareLink = Schemas['TvShareLinkSummary'];
export type TvShareLinkCreated = Schemas['TvShareLinkCreated'];
export type TvMember = Schemas['TvMemberName'];

/** Uma pessoa diante de uma TV, para o administrador. */
export interface TvPerson {
  readonly id: string;
  /** Vazio: o servidor não soube nomear a conta. */
  readonly name: string;
  readonly uses: boolean;
  readonly paused: boolean;
  /** A conta tem o módulo da TV: sem ele a API a aceita na lista, mas ela não vê TV nenhuma. */
  readonly opensTv: boolean;
}

const BASE = `${APP_CONFIG.apiBase}/v1/tv`;

/** Quem usa uma TV da conta e os links de uso único que a compartilham. O segredo de um link só viaja no corpo. */
@Injectable({ providedIn: 'root' })
export class TvShareApi {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly authApi = inject(AuthApi);
  private readonly session = inject(SessionState);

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

  /**
   * As pessoas ativas que o administrador administra e se cada uma usa a TV; no fim, quem já a usa e não é uma delas. A
   * própria conta fica de fora: ela é a dona.
   */
  async people(tvId: string): Promise<readonly TvPerson[]> {
    const [guests, members] = await Promise.all([this.activeGuests(), this.members(tvId)]);
    const using = new Set(members.map((member) => member.userId));
    const known = new Set([this.session.accountId(), ...guests.map((guest) => guest.id)]);
    return [
      ...guests.map((guest) => ({
        id: guest.id,
        name: guest.displayName,
        uses: using.has(guest.id),
        paused: guest.pausedAt !== null,
        opensTv: guest.permissions.includes('module:tv'),
      })),
      ...members
        .filter((member) => !known.has(member.userId))
        .map((member) => ({
          id: member.userId,
          name: member.displayName,
          uses: true,
          paused: false,
          opensTv: true,
        })),
    ];
  }

  /** Há mais alguém com conta ativa além do administrador. */
  async hasPeople(): Promise<boolean> {
    return (await this.activeGuests()).length > 0;
  }

  /**
   * Põe e tira pessoas de uma vez (só o administrador põe) e devolve quem ficou. A rota troca a lista inteira, então a de
   * agora é lida logo antes e só o que mudou aqui se aplica a ela. A leitura e o envio são uma chamada só para a sessão:
   * depois da passkey, que pode demorar, os dois se repetem, e nunca uma lista velha.
   */
  async changeMembers(
    tvId: string,
    changes: ReadonlyMap<string, boolean>,
  ): Promise<readonly string[]> {
    return this.auth.authorized(async (token) => {
      // Com o token já no pedido o interceptador não o repete sozinho: quem repete é esta chamada, desde a leitura.
      const headers = { Authorization: `Bearer ${token}` };
      const { userIds } = await this.readMembers(tvId);
      const wanted = new Set(userIds);
      for (const [userId, uses] of changes) {
        if (uses) wanted.add(userId);
        else wanted.delete(userId);
      }
      const body: Schemas['UpdateTvMembersRequest'] = { userIds: [...wanted] };
      const result = await firstValueFrom(
        this.http.put<Schemas['TvMembersResponse']>(`${tvUrl(tvId)}/members`, body, { headers }),
      );
      return result.userIds;
    });
  }

  private async activeGuests(): Promise<readonly GuestSummary[]> {
    const guests = await this.auth.authorized((token) => this.authApi.guests(token));
    return guests.filter((guest) => guest.disabledAt === null);
  }

  private readMembers(tvId: string): Promise<Schemas['TvMembersResponse']> {
    return firstValueFrom(this.http.get<Schemas['TvMembersResponse']>(`${tvUrl(tvId)}/members`));
  }
}

function tvUrl(tvId: string): string {
  return `${BASE}/tvs/${encodeURIComponent(tvId)}`;
}
