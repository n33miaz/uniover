import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { components } from '../../core/api/generated/schema';
import { problemOf } from '../../core/auth/api-problem';
import { APP_CONFIG } from '../../core/config/app-config';
import type { FamilyTime } from '../../shared/usage/usage-days';

type Schemas = components['schemas'];
export type Household = Schemas['HouseholdResponse'];
export type Member = Schemas['HouseholdMemberResponse'];
export type Share = Schemas['HouseholdShareChoice'];
/** A module that the account can give, with its things. */
export type Offer = Schemas['HouseholdModuleResponse'];
/** A link that nobody used yet. The secret was only in the answer that created it. */
export type Invite = Schemas['HouseholdInviteResponse'];
export type Kind = 'family' | 'guest';

const BASE = `${APP_CONFIG.apiBase}/v1/identity/household`;

/** The family of the account and the ones it is in. No answer has the secret of a link, except the one that creates it. */
@Injectable({ providedIn: 'root' })
export class FamilyApi {
  private readonly http = inject(HttpClient);

  families(): Promise<Schemas['HouseholdsResponse']> {
    return firstValueFrom(this.http.get<Schemas['HouseholdsResponse']>(BASE));
  }

  things(): Promise<Offer[]> {
    return firstValueFrom(this.http.get<Offer[]>(`${BASE}/things`));
  }

  create(name: string): Promise<Household> {
    return firstValueFrom(this.http.post<Household>(BASE, { name }));
  }

  setShares(shares: readonly Share[]): Promise<Household> {
    return firstValueFrom(this.http.put<Household>(`${BASE}/shares`, { shares }));
  }

  invite(
    body: Schemas['HouseholdInviteRequest'],
  ): Promise<Schemas['HouseholdInviteCreatedResponse']> {
    return firstValueFrom(
      this.http.post<Schemas['HouseholdInviteCreatedResponse']>(`${BASE}/invites`, body),
    );
  }

  invites(): Promise<Invite[]> {
    return firstValueFrom(this.http.get<Invite[]>(`${BASE}/invites`));
  }

  revokeInvite(id: string): Promise<unknown> {
    return this.post(`invites/${encodeURIComponent(id)}/revoke`);
  }

  change(userId: string, body: Schemas['HouseholdMemberRequest']): Promise<unknown> {
    return firstValueFrom(this.http.put(`${BASE}/members/${encodeURIComponent(userId)}`, body));
  }

  act(userId: string, action: 'extend' | 'pause' | 'resume' | 'remove'): Promise<unknown> {
    return this.post(`members/${encodeURIComponent(userId)}/${action}`);
  }

  /** The time of use of a member, only of the things of who asks. */
  usage(userId: string): Promise<FamilyTime> {
    return firstValueFrom(
      this.http.get<FamilyTime>(`${BASE}/members/${encodeURIComponent(userId)}/usage`),
    );
  }

  /** What a member did with the things of who asks, the newest first. */
  activity(userId: string, limit: number, cursor: string | null): Promise<Schemas['AuditPage']> {
    return firstValueFrom(
      this.http.get<Schemas['AuditPage']>(
        `${BASE}/members/${encodeURIComponent(userId)}/activity`,
        { params: { limit, ...(cursor ? { cursor } : {}) } },
      ),
    );
  }

  leave(id: string): Promise<unknown> {
    return this.post(`${encodeURIComponent(id)}/leave`);
  }

  private post(path: string): Promise<unknown> {
    return firstValueFrom(this.http.post(`${BASE}/${path}`, null));
  }
}

/** What went wrong with the family, in words. */
export function familyError(error: unknown): string {
  const problem = problemOf(error);
  switch (problem?.kind) {
    case 'step-up-required':
      return $localize`:@@family.unconfirmed:Faltou a confirmação. Nada mudou.`;
    case 'invalid-password':
      return $localize`:@@family.wrong-password:Senha incorreta. Confira e tente de novo.`;
    case 'login-locked':
      return $localize`:@@family.locked:Muitas tentativas erradas. Espere um pouco.`;
    case 'household-extend-limit':
      return $localize`:@@family.extend-limit:O prazo já está no máximo. Escolha outro prazo.`;
    case 'household-full':
      return $localize`:@@family.full:A família já está completa.`;
    case 'household-too-many-shares':
      return $localize`:@@family.too-many-shares:Há coisas demais na família. Tire alguma antes.`;
    case 'too-many-invites':
      return $localize`:@@family.too-many-invites:Há links demais esperando. Cancele um.`;
  }
  return problem?.isNetwork
    ? $localize`:@@family.offline:Sem sinal. Tente de novo quando voltar.`
    : $localize`:@@family.failed:Não deu certo. Tente de novo.`;
}
