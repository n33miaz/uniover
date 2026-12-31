import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom, fromEvent, takeUntil } from 'rxjs';
import type { components } from '../../core/api/generated/schema';
import { FOLLOWS_JOINED } from '../../core/api/tv-join';
import { APP_CONFIG } from '../../core/config/app-config';
import { PcHttp } from '../../core/direct/pc-http';
import { AgentBeacon, readAgentBeacons } from './agent-beacon';

/** Aparelho pareado, como a API lista (tipo gerado do OpenAPI). */
export type DeviceAgent = Omit<components['schemas']['AgentSummary'], 'own'> & {
  /** Quem olha a lista pareou este PC (e pode renomeá-lo). Uma API antiga não manda. */
  own?: boolean;
};

/** Um computador da própria conta: só o que ela precisa para cuidar dele. */
export type OwnPc = components['schemas']['OwnAgentSummary'];

/** O computador que uma aprovação criou: diz qual esperar na lista, mesmo com outro entrando na mesma hora. */
export interface ApprovedPc {
  readonly id: string;
  readonly name: string;
}

/**
 * Um aviso de computador. `offline` (o padrão, e o que uma API antiga manda sem `kind`) é uma queda: `recoveredAt`
 * preenchido quer dizer que ele já voltou. `update_failed` é uma falha de atualização: `detectedAt` é a hora da falha e
 * `detail` o resumo curto que o agente mandou.
 */
export interface AgentAlert {
  readonly id: string;
  readonly agentId: string;
  readonly agentName: string;
  readonly detectedAt: string;
  readonly lastSeenAt: string | null;
  readonly recoveredAt: string | null;
  readonly kind?: 'offline' | 'update_failed';
  readonly detail?: string | null;
}

/** Uma TV e o computador que a controla, só o que a tela de Dispositivos mostra. */
export interface DeviceTv {
  readonly id: string;
  readonly name: string;
  readonly agentSlug: string | null;
  readonly online: boolean;
}

/** O fim do registro de um agente, já sem segredos (o agente os remove antes de enviar). */
export interface AgentLog {
  readonly text: string;
  readonly lines: number;
  /** O agente cortou as linhas mais antigas para caber no limite do canal. */
  readonly truncated: boolean;
  readonly at: string;
}

/**
 * O que se pode pedir ao agente: `update` (atualizar agora), `restart` (reiniciar o agente) ou `rollback` (voltar para a
 * versão anterior que a última atualização guardou).
 */
export type MaintenanceAction = 'update' | 'restart' | 'rollback';

/** Quantas linhas do registro a tela pede. */
export const LOG_LINES = 300;

const UNLOCK_CODE = /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/;

const BASE = `${APP_CONFIG.apiBase}/v1/devices`;
const TV_BASE = `${APP_CONFIG.apiBase}/v1/tv`;

/**
 * Cliente da API de aparelhos. Usa o `HttpClient`, cujos interceptadores já levam o Bearer, renovam a sessão e,
 * no 403 de confirmação pendente, abrem a passkey e repetem o pedido uma única vez; por isso nada aqui trata isso.
 */
@Injectable({ providedIn: 'root' })
export class DevicesApi {
  private readonly http = inject(HttpClient);
  private readonly pcHttp = inject(PcHttp);

  list(): Promise<readonly DeviceAgent[]> {
    return firstValueFrom(this.http.get<DeviceAgent[]>(`${BASE}/agents`));
  }

  /** Só os computadores que esta conta pareou (403 sem o controle do PC). */
  listOwn(): Promise<readonly OwnPc[]> {
    return firstValueFrom(this.http.get<OwnPc[]>(`${BASE}/agents/own`));
  }

  /**
   * Whether the PC waits at the Windows sign-in screen and takes a connection (ADR 0046). `null`: the server does not know
   * the route or the PC is not of this account. Route outside the generated client.
   */
  async prelogonAvailable(id: string): Promise<boolean | null> {
    try {
      const dto = await firstValueFrom(
        this.http.get<{ available?: unknown } | null>(
          `${BASE}/agents/${encodeURIComponent(id)}/prelogon`,
        ),
      );
      return dto?.available === true;
    } catch (error) {
      const status = error instanceof HttpErrorResponse ? error.status : 0;
      if (status === 403 || status === 404) return null;
      throw error;
    }
  }

  async unlockEnabled(): Promise<boolean> {
    const info = await firstValueFrom(
      this.http.get<components['schemas']['DevicesModuleInfo']>(`${BASE}/info`),
    );
    return Array.isArray(info?.features) && info.features.includes('pc.unlock.v1');
  }

  /** `null`: o PC não é desta conta (404) ou ela não tem o controle do PC (403). Rota fora do cliente gerado. */
  async unlockTrustCode(id: string): Promise<string | null> {
    let dto: Record<string, unknown> | null;
    try {
      dto = await firstValueFrom(
        this.http.get<Record<string, unknown>>(
          `${BASE}/agents/${encodeURIComponent(id)}/unlock-trust`,
        ),
      );
    } catch (error) {
      const status = error instanceof HttpErrorResponse ? error.status : 0;
      if (status === 403 || status === 404) return null;
      throw error;
    }
    const code = dto?.['code'];
    if (typeof code !== 'string' || !UNLOCK_CODE.test(code)) {
      throw new Error('resposta inesperada de unlock-trust');
    }
    return code;
  }

  /** Pede a aprovação da tela de bloqueio (depois da passkey) e devolve quantas conexões abriram. */
  async approveUnlock(id: string): Promise<number> {
    const dto = await firstValueFrom(
      this.http.post<{ opened?: unknown }>(
        `${BASE}/agents/${encodeURIComponent(id)}/unlock-approval`,
        null,
      ),
    );
    const opened = dto?.opened;
    if (typeof opened !== 'number' || !Number.isInteger(opened) || opened < 1) {
      throw new Error('resposta inesperada de unlock-approval');
    }
    return opened;
  }

  /** O PC em uso; `unlock`: ele está conectado e anuncia que aceita aprovar a tela de bloqueio. */
  async currentPc(): Promise<{
    readonly id: string;
    readonly name: string;
    readonly unlock: boolean;
  } | null> {
    const dto = await firstValueFrom(
      this.pcHttp.get<components['schemas']['PcStatusResponse']>('status'),
    );
    if (!dto?.agentId) return null;
    const unlock = dto.online === true && !!dto.capabilities?.includes('pc.unlock.v1');
    return { id: dto.agentId, name: dto.name ?? 'PC', unlock };
  }

  /** A última baliza de partida e a última conexão recusada de cada computador (só o administrador). */
  async beacons(): Promise<readonly AgentBeacon[]> {
    const dto = await firstValueFrom(
      this.http.get<components['schemas']['AgentBeaconsResponse']>(`${BASE}/agents/beacons`),
    );
    return readAgentBeacons(dto);
  }

  /** Avisos de queda ainda não vistos (só o administrador). */
  alerts(): Promise<readonly AgentAlert[]> {
    return firstValueFrom(this.http.get<AgentAlert[]>(`${BASE}/agent-alerts`));
  }

  /** O administrador dispensou um aviso específico, sem esconder os demais. */
  async markAlertSeen(id: string): Promise<void> {
    await firstValueFrom(
      this.http.post(`${BASE}/agent-alerts/${encodeURIComponent(id)}/seen`, null),
    );
  }

  /** As TVs com o computador de cada uma; leitura do módulo da TV, só o administrador. */
  async tvs(): Promise<readonly DeviceTv[]> {
    const dto = await firstValueFrom(
      this.http.get<{ items?: unknown }>(`${TV_BASE}/tvs`, { params: FOLLOWS_JOINED }),
    );
    if (!Array.isArray(dto?.items)) return [];
    return dto.items.flatMap((item: unknown): DeviceTv[] => {
      if (!item || typeof item !== 'object') return [];
      const dto = item as Record<string, unknown>;
      if (typeof dto['id'] !== 'string' || typeof dto['name'] !== 'string') return [];
      return [
        {
          id: dto['id'],
          name: dto['name'],
          agentSlug: typeof dto['agentSlug'] === 'string' ? dto['agentSlug'] : null,
          online: dto['online'] === true,
        },
      ];
    });
  }

  /** Aprova o código e, por padrão, cria a TV já ligada ao computador. Exige a mesma confirmação com passkey usada ao criar uma TV. */
  approve(
    userCode: string,
    name: string | null,
    tvName: string | null,
    tvMemberIds: readonly string[],
    createTv?: boolean,
  ): Promise<ApprovedPc> {
    const body: components['schemas']['ApprovePairingRequest'] = {
      userCode,
      name,
      tvName,
      tvMemberIds: [...tvMemberIds],
      ...(createTv === undefined ? {} : { createTv }),
    };
    return firstValueFrom(this.http.post<ApprovedPc>(`${BASE}/pairing/approve`, body));
  }

  /**
   * O convidado aprova o pareamento do PC dele. A TV nasce só com ele (nunca a padrão), com o apelido dado (ou "TV");
   * com `createTv` falso o computador entra sem TV. Exige a senha reconfirmada pouco antes (ver
   * `AuthApi.stepUpWithPassword`).
   */
  approveOwn(userCode: string, tvName: string | null, createTv?: boolean): Promise<ApprovedPc> {
    const body: components['schemas']['ApproveOwnPairingRequest'] = {
      userCode,
      name: null,
      tvName,
      ...(createTv === undefined ? {} : { createTv }),
    };
    return firstValueFrom(this.http.post<ApprovedPc>(`${BASE}/pairing/approve-own`, body));
  }

  /** Começa uma instalação na página de conectar; o computador que sair dela é desta conta. */
  openConnectSession(): Promise<components['schemas']['ConnectSessionResponse']> {
    return firstValueFrom(
      this.http.post<components['schemas']['ConnectSessionResponse']>(
        `${BASE}/connect/sessions`,
        null,
      ),
    );
  }

  /** Um bilhete curto e de uso único, para o programa deste computador. */
  connectTicket(id: string): Promise<components['schemas']['ConnectTicketResponse']> {
    return firstValueFrom(
      this.http.post<components['schemas']['ConnectTicketResponse']>(
        `${BASE}/connect/sessions/${encodeURIComponent(id)}/ticket`,
        null,
      ),
    );
  }

  /** O computador que saiu da instalação. A API segura a resposta por até `wait` segundos e responde na hora em que ele entra. */
  connectStatus(
    id: string,
    wait: number,
    cancel: AbortSignal,
  ): Promise<components['schemas']['ConnectStatusResponse']> {
    return firstValueFrom(
      this.http
        .get<components['schemas']['ConnectStatusResponse']>(
          `${BASE}/connect/sessions/${encodeURIComponent(id)}`,
          { params: { wait } },
        )
        .pipe(takeUntil(fromEvent(cancel, 'abort'))),
    );
  }

  /**
   * A leitura do QR: conecta na hora quando a API sabe que o computador é de quem o está instalando; senão responde
   * `pairing-confirmation-required` e vale a aprovação de sempre.
   */
  connectByCode(userCode: string): Promise<ApprovedPc> {
    const body: components['schemas']['ConnectByCodeRequest'] = { userCode };
    return firstValueFrom(this.http.post<ApprovedPc>(`${BASE}/pairing/connect`, body));
  }

  /** Desfaz a conexão que esta conta acabou de fazer. */
  async undoConnect(id: string): Promise<void> {
    await firstValueFrom(this.http.post(`${BASE}/connect/undo/${encodeURIComponent(id)}`, null));
  }

  async deny(userCode: string): Promise<void> {
    const body: components['schemas']['DenyPairingRequest'] = { userCode };
    await firstValueFrom(this.http.post(`${BASE}/pairing/deny`, body));
  }

  /** O fim do registro do agente (só o administrador). Falhas vêm como problema da API: `agent-outdated`, `agent-offline`... */
  async logs(id: string, lines = LOG_LINES): Promise<AgentLog> {
    const body: components['schemas']['AgentLogsRequest'] = { lines };
    const response = await firstValueFrom(
      this.http.post<components['schemas']['AgentLogsResponse']>(
        `${BASE}/agents/${encodeURIComponent(id)}/logs`,
        body,
      ),
    );
    return {
      text: response.text,
      lines: Number(response.lines),
      truncated: response.truncated,
      at: response.at,
    };
  }

  /**
   * Atualiza ou reinicia o agente. Pede a passkey (o interceptador abre o diálogo e repete o pedido); a API só
   * responde depois que o agente entregou o pedido ao supervisor do PC.
   */
  async maintain(id: string, action: MaintenanceAction): Promise<void> {
    const body: components['schemas']['AgentMaintenanceRequest'] = { action };
    await firstValueFrom(
      this.http.post(`${BASE}/agents/${encodeURIComponent(id)}/maintenance`, body),
    );
  }

  /** Ação protetora: sem passkey, e repetir é inofensivo. */
  async revoke(id: string): Promise<void> {
    const body: components['schemas']['RevokeAgentRequest'] = { reason: null };
    await firstValueFrom(this.http.post(`${BASE}/agents/${encodeURIComponent(id)}/revoke`, body));
  }

  /** Troca o nome de um computador da própria conta e devolve o nome guardado; 404: ele já não é dela. */
  async renameOwn(id: string, name: string): Promise<string> {
    const body: components['schemas']['RenameAgentRequest'] = { name };
    const response = await firstValueFrom(
      this.http.post<components['schemas']['RenameAgentResponse']>(
        `${BASE}/agents/${encodeURIComponent(id)}/rename-own`,
        body,
      ),
    );
    return response.name;
  }

  /** Como `revoke`, para um computador da própria conta; 404: ele já não é dela. */
  async revokeOwn(id: string): Promise<void> {
    const body: components['schemas']['RevokeAgentRequest'] = { reason: null };
    await firstValueFrom(
      this.http.post(`${BASE}/agents/${encodeURIComponent(id)}/revoke-own`, body),
    );
  }
}
