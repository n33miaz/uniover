import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { components } from '../api/generated/schema';
import { isStepUpRequired, problemOf } from '../auth/api-problem';
import { AuthApi } from '../auth/auth-api';
import { AuthService } from '../auth/auth.service';
import { APP_CONFIG } from '../config/app-config';
import { SessionState } from '../session/session-state';

type Schemas = components['schemas'];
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

/** O que mudou na tela, por conta: `true` passa a usar a TV, `false` sai dela. */
export type TvPeopleChanges = ReadonlyMap<string, boolean>;

/** Quem usa uma TV: o único lugar que lê e escreve essa lista. */
@Injectable({ providedIn: 'root' })
export class TvPeople {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly authApi = inject(AuthApi);
  private readonly session = inject(SessionState);

  /** Todas as contas da TV; a que o servidor não soube nomear vem com o nome vazio. */
  async members(tvId: string): Promise<readonly TvMember[]> {
    const { userIds, members } = await this.read(tvId);
    const names = new Map(members.map((member) => [member.userId, member.displayName]));
    return userIds.map((userId) => ({ userId, displayName: names.get(userId) ?? '' }));
  }

  /**
   * As pessoas ativas que o administrador administra e se cada uma usa a TV; no fim, quem já a usa e não é uma delas. A
   * própria conta fica de fora: ela é a dona. Sem TV (`null`, a que ainda vai ser criada) ninguém a usa.
   */
  async people(tvId: string | null): Promise<readonly TvPerson[]> {
    const [accounts, members] = await Promise.all([
      this.auth.authorized((token) => this.authApi.guests(token)),
      tvId === null ? [] : this.members(tvId),
    ]);
    const guests = accounts.filter((guest) => guest.disabledAt === null);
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
        .map(({ userId: id, displayName: name }) => ({
          id,
          name,
          uses: true,
          paused: false,
          opensTv: true,
        })),
    ];
  }

  /**
   * Põe e tira pessoas de uma vez (só o administrador põe) e devolve quem ficou. A rota troca a lista inteira, então a de
   * agora é lida logo antes e só o que mudou aqui se aplica a ela. A leitura e o envio são uma chamada só para a sessão:
   * depois da passkey, que pode demorar, os dois se repetem, e nunca uma lista velha.
   */
  async change(tvId: string, changes: TvPeopleChanges): Promise<readonly string[]> {
    return this.auth.authorized(async (token) => {
      // Com o token já no pedido o interceptador não o repete sozinho: quem repete é esta chamada, desde a leitura.
      const headers = { Authorization: `Bearer ${token}` };
      const wanted = new Set((await this.read(tvId)).userIds);
      for (const [userId, uses] of changes) {
        if (uses) wanted.add(userId);
        else wanted.delete(userId);
      }
      const body: Schemas['UpdateTvMembersRequest'] = { userIds: [...wanted] };
      const result = await firstValueFrom(
        this.http.put<Schemas['TvMembersResponse']>(membersUrl(tvId), body, { headers }),
      );
      return result.userIds;
    });
  }

  private async read(tvId: string): Promise<Schemas['TvMembersResponse']> {
    const list = await firstValueFrom(
      this.http.get<Schemas['TvMembersResponse']>(membersUrl(tvId)),
    );
    // Uma resposta sem a lista não é uma lista vazia: escrita por cima, ela tiraria todo mundo.
    if (!Array.isArray(list?.userIds)) throw new Error('Lista de contas em formato inesperado.');
    return list;
  }
}

function membersUrl(tvId: string): string {
  return `${APP_CONFIG.apiBase}/v1/tv/tvs/${encodeURIComponent(tvId)}/members`;
}

/** O texto das recusas que as telas de quem usa a TV têm em comum; `other` para o resto. */
export function tvPeopleError(error: unknown, other: string): string {
  const problem = problemOf(error);
  if (problem && isStepUpRequired(problem)) {
    return $localize`:@@tv.share.error.unconfirmed:Faltou a confirmação. Nada mudou.`;
  }
  if (problem?.isNetwork) {
    return $localize`:@@tv.share.error.offline:Sem sinal. Tente de novo quando voltar.`;
  }
  return other;
}
