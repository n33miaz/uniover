import { HttpClient } from '@angular/common/http';
import { Injectable, Injector, inject } from '@angular/core';
import { FOLLOWS_JOINED } from '../../../core/api/tv-join';
import type { components } from '../../../core/api/generated/schema';
import { APP_CONFIG } from '../../../core/config/app-config';
import { TvJoined } from './tv-joined';
import { TvSelection } from './tv-selection';
import type { TvLayoutValue } from './tv-prefs';
import { phoneCommandFailure, phoneErrorCode } from './transport/phone-errors';
import { type PhoneTv, PhoneTvs, isDeviceTv, isPhoneTv } from './transport/phone-tvs';
import { TvTransport } from './transport/tv-transport';
import {
  TvCleanupResult,
  TvKey,
  TvPowerOffOutcome,
  TvSettingsScreen,
  TvShortcut,
  TvState,
  TvSummary,
  normalizeShortcut,
  parseShortcuts,
  parseState,
  parseTvs,
} from './tv-types';

const BASE = `${APP_CONFIG.apiBase}/v1/tv`;

export interface TvPowerSchedule {
  id: string;
  dueAtUtc: string;
  timeZone: string;
  status: 'pending' | 'dispatching' | 'completed' | 'cancelled';
  result: string | null;
  reason: string | null;
  version: number;
}

export interface TvPowerScheduleResponse {
  active: TvPowerSchedule | null;
  last: TvPowerSchedule | null;
}

export interface TvCleanupReport {
  kind: string;
  trigger: string;
  startedAt: string;
  durationMs: number;
  memoryBeforeMb: number | null;
  memoryAfterMb: number | null;
  freedMb: number | null;
  closedApps: number;
  result: string;
  reason: string | null;
}

/** Caminho do fluxo de eventos (o cookie de bilhete do `StreamService` é a credencial, nunca um token na URL). */
export const TV_EVENTS_PATH = `${BASE}/events`;

/** O fluxo de eventos da TV escolhida: com `tvId` só chegam os eventos dela; sem ele, os da única TV visível. */
export function tvEventsPath(tvId: string | null): string {
  return tvId ? `${TV_EVENTS_PATH}?tvId=${encodeURIComponent(tvId)}` : TV_EVENTS_PATH;
}

/**
 * O que a TV contou ao celular, por cima do que a API sabe dela (`base`): energia, volume e app são os do celular, e o
 * resto (o PC, a permissão do ADB) continua sendo o da API.
 */
export function phoneState(tv: PhoneTv | null, base: TvState | null): TvState {
  const status = tv?.status;
  return {
    agentOnline: false,
    updatedAt: null,
    ...base,
    power: status?.power ?? 'unknown',
    volume: status?.volume ?? null,
    app: status?.app ?? null,
    connection: status?.reachable ? 'hot' : status?.needsPairing ? 'not_paired' : 'disconnected',
  };
}

/**
 * Cliente da API da TV. Usa o `HttpClient` do app (os interceptadores levam o Bearer e renovam a sessão); o
 * cliente é buscado só na hora da chamada, para a tela abrir mesmo onde ele não foi provido (nos testes de rota).
 * Teclas e comandos não passam pela fila offline: controle é em tempo real, e um comando velho executado depois
 * seria pior do que nenhum.
 *
 * Conhecida a lista de TVs, toda chamada leva `?tvId=` da TV em uso (`TvSelection`), lida no instante da chamada: o pedido
 * que já saiu continua sendo da TV de quando saiu, mesmo que a pessoa troque de TV em seguida.
 *
 * Teclas, texto, abrir app, configurações e desligar saem por quem alcança a TV agora (`TvTransport`): o celular ou o PC dela.
 * Quem chama não sabe por onde o comando foi. Todo o resto só existe pela nuvem. Uma TV sem PC não a usa, a não ser pela disposição dela, quando é da conta.
 */
@Injectable({ providedIn: 'root' })
export class TvApi {
  private readonly injector = inject(Injector);
  private readonly selection = inject(TvSelection);
  private readonly joined = inject(TvJoined);
  private readonly transport = inject(TvTransport);
  private readonly phones = inject(PhoneTvs);

  /** A TV with no PC: the server sends it no command and knows nothing of its state. */
  private get onlyPhone(): boolean {
    return isPhoneTv(this.selection.tvId());
  }

  private get http(): HttpClient {
    return this.injector.get(HttpClient);
  }

  /** O parâmetro `tvId` da TV em uso, quando ela já é conhecida. */
  private target(): { params?: { tvId: string } } {
    const tvId = this.selection.tvId();
    return tvId ? { params: { tvId } } : {};
  }

  /** As TVs que a conta vê, com o que cada uma oferece. Não leva `tvId`: é a lista de onde ele vem. */
  async tvs(): Promise<TvSummary[]> {
    const dto = await this.joined.send(
      this.http.get<unknown>(`${BASE}/tvs`, { params: FOLLOWS_JOINED }),
    );
    const list = parseTvs(dto);
    if (!list) throw new Error('Lista de TVs em formato inesperado.');
    return list;
  }

  /** Confere se já houve pareamento, inclusive quando o PC está desligado ou foi revogado. */
  async hasPcPairingHistory(): Promise<boolean> {
    const agents = await this.joined.send(
      this.http.get<unknown>(`${APP_CONFIG.apiBase}/v1/devices/agents`),
    );
    if (!Array.isArray(agents)) throw new Error('Lista de PCs em formato inesperado.');
    return agents.length > 0;
  }

  /** Base comum da TV; 204 indica que o dono ainda não a definiu. */
  async layout(tvId: string): Promise<TvLayoutValue | null> {
    if (isDeviceTv(tvId)) return null;
    const result = await this.joined.send(
      this.http.get<TvLayoutValue | null>(`${BASE}/layout`, { params: { tvId } }),
    );
    return result;
  }

  async seedLayout(tvId: string, value: TvLayoutValue): Promise<TvLayoutValue> {
    if (isDeviceTv(tvId)) return value;
    return this.joined.send(
      this.http.post<TvLayoutValue>(`${BASE}/layout`, value, { params: { tvId } }),
    );
  }

  async saveLayout(tvId: string, value: TvLayoutValue): Promise<TvLayoutValue> {
    if (isDeviceTv(tvId)) return value;
    return this.joined.send(
      this.http.put<TvLayoutValue>(`${BASE}/layout`, value, { params: { tvId } }),
    );
  }

  /** Os apps que a própria TV contou ao celular, na forma dos atalhos. */
  private async phoneApps(): Promise<TvShortcut[]> {
    const tv = this.phones.find(this.selection.tvId());
    if (!tv?.features.includes('apps')) return [];
    try {
      const list = await this.phones.plugin()!.apps({ id: tv.nativeId });
      return list.apps.map((app, index) => ({
        id: app.id,
        position: index + 1,
        package: app.id,
        tvLabel: app.name,
        customLabel: null,
        enabled: true,
        installed: true,
        iconDataUri: null,
      }));
    } catch (error) {
      throw phoneCommandFailure(phoneErrorCode(error));
    }
  }

  async state(): Promise<TvState> {
    if (this.onlyPhone) return phoneState(this.phones.find(this.selection.tvId()), null);
    const dto = await this.joined.send(
      this.http.get<components['schemas']['TvState']>(`${BASE}/state`, this.target()),
    );
    const state = parseState(dto);
    if (!state) throw new Error('Estado da TV em formato inesperado.');
    return state;
  }

  async shortcuts(): Promise<TvShortcut[]> {
    if (this.onlyPhone) return this.phoneApps();
    const dto = await this.joined.send(
      this.http.get<TvShortcut[]>(`${BASE}/shortcuts`, this.target()),
    );
    return parseShortcuts(dto) ?? [];
  }

  /**
   * Pareia a Android TV de novo, só pelo dono e só por toque dele. Sem `code` a TV mostra um código de 6 caracteres na
   * tela; com ele o pareamento termina. O código vai só no corpo (nunca na URL) e nunca é guardado nem registrado.
   */
  async pair(code?: string): Promise<void> {
    await this.joined.send(
      this.http.post(`${BASE}/pair`, code === undefined ? {} : { code }, this.target()),
    );
  }

  /** O dono fechou a folha de pareamento: o computador da TV larga o pareamento que esperava o código. */
  async cancelPair(): Promise<void> {
    await this.joined.send(this.http.post(`${BASE}/pair`, { cancel: true }, this.target()));
  }

  /** Pré-aquece a sessão com a TV; o servidor responde 202 sem esperar o agente. */
  async wake(): Promise<void> {
    if (this.onlyPhone) return;
    await this.joined.send(this.http.post(`${BASE}/wake`, null, this.target()));
  }

  /**
   * Liga a TV pelo computador dela, só por toque da pessoa. Devolve o desfecho (`on`, `already_on`, `waking` ou
   * `uncertain`), ou `null` no 202 de um agente que ainda não sabe ligar: ele fez só o que {@link wake} faz.
   */
  async powerOn(): Promise<string | null> {
    // A TV whose PC is on another one is turned on by that PC.
    if (this.onlyPhone && !this.selection.selected()?.away) return null;
    const answer = await this.joined.send(
      this.http.post<components['schemas']['TvPowerOnOk'] | null>(
        `${BASE}/power/on`,
        null,
        this.target(),
      ),
    );
    return answer?.outcome ?? null;
  }

  /** Avisa que há alguém na tela da TV (visível agora); a API responde 202 sem esperar o agente e repassa no máximo um a cada 10 s. */
  async presence(): Promise<void> {
    if (this.onlyPhone) return;
    await this.joined.send(this.http.post(`${BASE}/presence`, null, this.target()));
  }

  /** `POWER` nunca passa aqui (a API responde 400): desligar é {@link powerOff}. */
  async sendKey(key: TvKey): Promise<void> {
    await this.transport.send({ kind: 'key', key });
  }

  /** Abre na TV a tela de rede ou as configurações (lista fechada); só por toque da pessoa, nunca sozinho. */
  async openSettings(screen: TvSettingsScreen): Promise<void> {
    await this.transport.send({ kind: 'settings', screen });
  }

  async sendText(text: string): Promise<void> {
    await this.transport.send({ kind: 'text', text });
  }

  /**
   * Sem passkey (decisão do dono): o freio é o limite de comandos e a trilha de auditoria da API. Com `safe` o pedido é o
   * desligamento com leitura, que só se faz a agente que o declara: o agente lê a energia, aperta `POWER` uma vez se a
   * TV estiver ligada e confirma. Sem `safe` é o pedido de antes, sem corpo. Pelo celular a leitura sempre acontece.
   */
  async powerOff(safe = false): Promise<TvPowerOffOutcome> {
    return (await this.transport.send({ kind: 'power-off', safe })) ?? 'sent';
  }

  async powerSchedule(): Promise<TvPowerScheduleResponse> {
    if (this.onlyPhone) return { active: null, last: null };
    return this.joined.send(
      this.http.get<TvPowerScheduleResponse>(`${BASE}/power/schedule`, this.target()),
    );
  }

  async savePowerSchedule(
    dueAtUtc: string,
    timeZone: string,
    version: number | null,
  ): Promise<TvPowerSchedule> {
    return this.joined.send(
      this.http.put<TvPowerSchedule>(
        `${BASE}/power/schedule`,
        { dueAtUtc, timeZone, version },
        this.target(),
      ),
    );
  }

  async cancelPowerSchedule(version: number): Promise<void> {
    const target = this.target();
    await this.joined.send(
      this.http.delete(`${BASE}/power/schedule`, {
        ...target,
        params: { ...(target.params ?? {}), version: String(version) },
      }),
    );
  }

  /**
   * Limpa a TV: alivia a memória e, só com o interruptor da TV ligado, fecha apps em segundo plano; não derruba o
   * controle. Leva alguns segundos (o servidor espera o agente por até 30 s), e devolve o que o agente relatou.
   */
  async cleanup(): Promise<TvCleanupResult> {
    return this.joined.send(
      this.http.post<TvCleanupResult>(`${BASE}/cleanup`, null, this.target()),
    );
  }

  latestCleanup(): Promise<TvCleanupReport | null> {
    if (this.onlyPhone) return Promise.resolve(null);
    return this.joined.send(
      this.http.get<TvCleanupReport | null>(`${BASE}/cleanup/latest`, this.target()),
    );
  }

  /** `packageName` só interessa quando o celular leva o comando: a API acha o app pelo atalho. */
  async launch(id: string, packageName?: string): Promise<void> {
    await this.transport.send({ kind: 'launch', id, package: packageName });
  }

  async refreshShortcuts(): Promise<void> {
    if (this.onlyPhone) return;
    await this.joined.send(this.http.post(`${BASE}/shortcuts/refresh`, null, this.target()));
  }

  /**
   * "É a mesma TV": a pessoa confirmou que o aparelho que responde agora no endereço da TV é ela (o MAC mudou), e o
   * agente refaz o registro da permissão do ADB. Não conecta a nada: o pedido de permissão vem depois, pelo de sempre.
   */
  async rebindAdb(): Promise<void> {
    await this.joined.send(this.http.post(`${BASE}/adb/rebind`, null, this.target()));
  }

  /** Muda só o que vier preenchido (`null` = não muda); texto vazio em `customLabel` apaga o nome próprio. */
  async updateShortcut(
    id: string,
    change: { customLabel?: string; enabled?: boolean },
  ): Promise<TvShortcut> {
    const body: components['schemas']['UpdateShortcutRequest'] = {
      customLabel: change.customLabel ?? null,
      enabled: change.enabled ?? null,
    };
    const updated = await this.joined.send(
      this.http.patch<TvShortcut>(
        `${BASE}/shortcuts/${encodeURIComponent(id)}`,
        body,
        this.target(),
      ),
    );
    return normalizeShortcut(updated);
  }

  /**
   * Grava a ordem dos atalhos (exige `tv:edit-shortcuts`). `ids` é a lista COMPLETA, na ordem desejada: a API recusa (400) tudo que
   * não for uma permutação exata dos atalhos que ela tem. Devolve a lista como ficou, já renumerada.
   */
  async reorderShortcuts(ids: readonly string[]): Promise<TvShortcut[]> {
    const body: components['schemas']['ReorderShortcutsRequest'] = { ids: [...ids] };
    const dto = await this.joined.send(
      this.http.put<TvShortcut[]>(`${BASE}/shortcuts/order`, body, this.target()),
    );
    const list = parseShortcuts(dto);
    if (!list) throw new Error('Lista de atalhos em formato inesperado.');
    return list;
  }
}
