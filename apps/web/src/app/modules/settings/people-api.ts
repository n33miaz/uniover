import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { components } from '../../core/api/generated/schema';
import { AuthService } from '../../core/auth/auth.service';
import { IDEMPOTENCY_HEADER } from '../../core/api/idempotency';
import { uuidV7 } from '../../core/offline-queue/uuid-v7';
import { APP_CONFIG } from '../../core/config/app-config';

type Schemas = components['schemas'];

export type CreatedInvite = Readonly<Schemas['CreateGuestInviteResponse']>;
export type GuestPermissions = Readonly<Schemas['GuestSummary']>;

/** O tempo de uso, os limites e os aparelhos de uma pessoa. */
export type PersonTime = Readonly<Schemas['PersonTime']>;
export type ModuleUsage = Readonly<Schemas['ModuleUsage']>;
/** O que a própria pessoa vê: os mesmos números, mais o que é medido e quem administra a conta. */
export type MyUsage = Readonly<Schemas['MyUsageResponse']>;
export type ModuleLimits = Schemas['ModuleLimits'];

/** Uma TV como o convite a mostra. `own`: a TV é da conta, e só essas podem ser compartilhadas. */
export interface AccountTv {
  readonly id: string;
  readonly name: string;
  readonly isDefault: boolean;
  readonly own: boolean;
  /** Sem computador: só o app Android a alcança, na mesma rede que ela. */
  readonly appOnly?: boolean;
}

/** A TV como a API a lista. A de antes não diz de quem ela é, nem se tem computador. */
type ListedTv = Pick<Schemas['TvSummary'], 'id' | 'name' | 'isDefault' | 'agentSlug'> &
  Partial<Pick<Schemas['TvSummary'], 'isOwner' | 'appOnly'>>;

/** Quantas vezes algo aconteceu nos últimos 7 e 30 dias. */
export interface UsageCounts {
  readonly last7Days: number;
  readonly last30Days: number;
}

/** Um módulo da Início como a conta o guardou: qual é e se aparece (a ordem é a da lista). */
export interface HomeEntry {
  readonly id: string;
  readonly enabled: boolean;
}

/**
 * Como a pessoa deixou a Início. `custom`: personalizou (`entries` traz a lista); `default`: já abriu o app que
 * sincroniza, mas nunca personalizou; `unknown`: nunca abriu depois de a sincronização existir.
 */
export interface PersonHome {
  readonly state: 'custom' | 'default' | 'unknown';
  readonly entries: readonly HomeEntry[];
}

/** O uso de uma conta, só contagens: o dono vê quando entrou e quanto usou, nunca o conteúdo. */
export interface PersonUsage {
  readonly id: string;
  readonly displayName: string;
  readonly role: string;
  readonly disabledAt: string | null;
  readonly lastAccessAt: string | null;
  readonly activeSessions: number;
  readonly tvCommands: UsageCounts;
  readonly workouts: UsageCounts;
  readonly home: PersonHome;
}

const BASE = `${APP_CONFIG.apiBase}/v1/identity`;

const guestUrl = (id: string) => `${BASE}/guests/${encodeURIComponent(id)}`;

/**
 * O que a tela Pessoas pede à API de identidade e o cliente de login ainda não faz: criar o convite já com as
 * permissões e mudar as de quem já entrou. Usa o `HttpClient`, cujos interceptadores levam o Bearer, renovam a
 * sessão e, no 403 de confirmação pendente, abrem a passkey e repetem o pedido uma única vez; por isso nada aqui trata
 * isso (o `DevicesApi` segue o mesmo desenho).
 */
@Injectable({ providedIn: 'root' })
export class PeopleApi {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);

  /** O uso de cada conta (último acesso, sessões, comandos da TV e treinos); só o administrador. */
  usage(): Promise<readonly PersonUsage[]> {
    return firstValueFrom(this.http.get<PersonUsage[]>(`${BASE}/people-usage`));
  }

  /**
   * As TVs que a conta vê e quais são dela. A posse vem da API (`isOwner`, com ou sem computador), nunca do papel da
   * conta. A API de antes não a dizia: aí ela é a do computador que controla a TV (`own`, mesmo já removido), e só então
   * a lista de computadores é pedida.
   */
  async tvs(): Promise<readonly AccountTv[]> {
    const { items } = await firstValueFrom(
      this.http.get<{ items: readonly ListedTv[] }>(`${APP_CONFIG.apiBase}/v1/tv/tvs`),
    );
    const paired = items.every((tv) => tv.isOwner !== undefined)
      ? new Set<string>()
      : await this.pairedSlugs();
    return items.map(({ id, name, isDefault, agentSlug, isOwner, appOnly }) => ({
      id,
      name,
      isDefault,
      own: isOwner ?? (agentSlug !== null && paired.has(agentSlug)),
      ...(appOnly && { appOnly }),
    }));
  }

  /**
   * Dá uma TV da conta a uma pessoa, ou a tira dela; só o administrador, com a passkey. A rota troca a lista inteira de quem
   * usa a TV: a leitura da lista de agora e o envio são uma chamada só para a sessão, que depois da passkey repete os dois.
   */
  setTvMember(tvId: string, personId: string, uses: boolean): Promise<void> {
    const url = `${APP_CONFIG.apiBase}/v1/tv/tvs/${encodeURIComponent(tvId)}/members`;
    return this.auth.authorized(async (token) => {
      // Com o token já no pedido o interceptador não o repete sozinho: quem repete é esta chamada, desde a leitura.
      const headers = { Authorization: `Bearer ${token}` };
      const { userIds } = await firstValueFrom(
        this.http.get<Schemas['TvMembersResponse']>(url, { headers }),
      );
      const others = userIds.filter((id) => id !== personId);
      const body: Schemas['UpdateTvMembersRequest'] = {
        userIds: uses ? [...others, personId] : others,
      };
      await firstValueFrom(this.http.put(url, body, { headers }));
    });
  }

  /** Os computadores que a conta pareou, também os removidos. */
  private async pairedSlugs(): Promise<ReadonlySet<string>> {
    const agents = await firstValueFrom(
      this.http.get<Schemas['AgentSummary'][]>(`${APP_CONFIG.apiBase}/v1/devices/agents`),
    );
    return new Set(agents.filter((agent) => agent.own).map((agent) => agent.slug));
  }

  /** Gerar o convite concede acesso: exige a passkey. A lista vai sempre explícita, para a tela mostrar o que foi enviado. */
  createInvite(
    displayName: string,
    permissions: readonly string[],
    tvIds: readonly string[] = [],
  ): Promise<CreatedInvite> {
    const body: Schemas['CreateGuestInviteRequest'] = {
      displayName,
      permissions: [...permissions],
      ...(tvIds.length > 0 ? { tvIds: [...tvIds] } : {}),
    };
    return firstValueFrom(this.http.post<CreatedInvite>(`${BASE}/guest-invites`, body));
  }

  /**
   * Troca as permissões de um convidado pela lista COMPLETA desejada (não é um acréscimo). Só o administrador, e com a
   * passkey: ampliar o acesso é conceder. Devolve o convidado como ficou.
   */
  setPermissions(id: string, permissions: readonly string[]): Promise<GuestPermissions> {
    const body: Schemas['SetGuestPermissionsRequest'] = { permissions: [...permissions] };
    return firstValueFrom(
      this.http.put<GuestPermissions>(`${BASE}/guests/${encodeURIComponent(id)}/permissions`, body),
    );
  }

  /** O tempo de uso e os limites de uma pessoa. */
  time(id: string): Promise<PersonTime> {
    return firstValueFrom(this.http.get<PersonTime>(`${guestUrl(id)}/usage`));
  }

  /** O tempo de uso da própria conta. */
  myUsage(): Promise<MyUsage> {
    return firstValueFrom(this.http.get<MyUsage>(`${BASE}/me/usage`));
  }

  /** Troca os limites pela lista COMPLETA: um módulo que fica de fora perde o limite. */
  setLimits(id: string, modules: readonly ModuleLimits[]): Promise<PersonTime> {
    const body: Schemas['SetUsageLimitsRequest'] = { modules: [...modules] };
    return firstValueFrom(this.http.put<PersonTime>(`${guestUrl(id)}/limits`, body));
  }

  /** Mais minutos só hoje. Soma a cada pedido: a chave impede que a repetição depois de renovar a sessão some duas vezes. */
  giveMinutes(id: string, module: string, minutes: number): Promise<PersonTime> {
    const body: Schemas['GiveExtraMinutesRequest'] = { module, minutes };
    return firstValueFrom(
      this.http.post<PersonTime>(`${guestUrl(id)}/extra-minutes`, body, {
        headers: { [IDEMPOTENCY_HEADER]: uuidV7() },
      }),
    );
  }

  /** Dá ou tira o poder de administrar pessoas. Só o dono, com a passkey. */
  async setPeopleManager(id: string, manages: boolean): Promise<void> {
    const url = `${guestUrl(id)}/people-manager`;
    await firstValueFrom(manages ? this.http.post(url, null) : this.http.delete(url));
  }
}
