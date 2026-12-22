import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, firstValueFrom, timeout } from 'rxjs';
import type { TvDiscoveryV1BodyTvsItemKind } from '../../../core/api/generated/agent/tv_discovery_v1';
import { APP_CONFIG } from '../../../core/config/app-config';
import { parseState } from './tv-types';

const BASE = `${APP_CONFIG.apiBase}/v1/tv`;

/**
 * How long each step waits for the API before it shows an error instead of a spinner. The scan and the Android pairing
 * wait longer than the API waits for the PC (30 s, plus 2 s for the list), so a late PC answer still arrives.
 */
export const TV_ADD_DEADLINES_MS = { scan: 45_000, pair: 45_000, create: 30_000, read: 15_000 } as const;

/** Ends the request with an error (and cancels it) when the API does not answer in `ms`. */
const within = <T>(request: Observable<T>, ms: number): Observable<T> => request.pipe(timeout(ms));

/** Um PC pareado que pode controlar uma TV (o `TvAgentChoice` da API). */
export interface AddPc {
  readonly slug: string;
  readonly name: string;
  readonly online: boolean;
}

/** Os tipos de TV que a procura do PC devolve (`tv.discovery.v1`) e que o passo a passo sabe conectar. */
export type AddTvKind = TvDiscoveryV1BodyTvsItemKind;
export const ADD_TV_KINDS = ['android', 'samsung', 'roku'] as const satisfies readonly AddTvKind[];
/** Fails to compile when the agent contract gains a kind this list does not name, instead of dropping it silently. */
export type AddTvKindsComplete<
  T extends never = Exclude<AddTvKind, (typeof ADD_TV_KINDS)[number]>,
> = T;

/**
 * Uma TV que o PC achou na rede dele; `controlled` é a TV que o conector desse PC controla agora. Qualquer uma pode ser
 * escolhida (`select`). Nunca há IP nem MAC.
 */
export interface AddFoundTv {
  readonly id: string;
  readonly kind: AddTvKind;
  readonly name: string | null;
  readonly controlled: boolean;
}

export type AddScanStatus = 'ok' | 'offline' | 'unsupported' | 'busy' | 'failed';

/** Como acabou a troca de TV do PC: `ok` (ele reinicia o conector para usá-la) ou por que não deu. */
export type AddSelectStatus = 'ok' | 'offline' | 'unsupported' | 'not_found' | 'failed';

/**
 * A TV recém-criada. Só o id: a API sempre a cria com `permissionNeeded: false` (o aviso de permissão que o agente mandou
 * antes de a TV existir não tem onde ficar), então esse campo não diz nada do "Permitir" de uma TV nova.
 */
export interface AddCreated {
  readonly id: string;
}

/**
 * As rotas do passo a passo "Conectar nova TV" (só do administrador; a API recusa as outras contas): os PCs, as TVs que
 * um PC acha na rede (`tv.discover.v1`), criar a TV ligada ao PC (pede a passkey) e parear a Android TV (`tv.pair.v1`).
 */
@Injectable({ providedIn: 'root' })
export class TvAddApi {
  private readonly http = inject(HttpClient);

  async pcs(): Promise<AddPc[]> {
    const dto = await firstValueFrom(this.http.get<{ agents?: unknown }>(`${BASE}/config`));
    const agents = Array.isArray(dto?.agents) ? (dto.agents as Record<string, unknown>[]) : [];
    return agents
      .filter((pc) => typeof pc?.['slug'] === 'string')
      .map((pc) => ({
        slug: pc['slug'] as string,
        name: typeof pc['name'] === 'string' ? pc['name'] : (pc['slug'] as string),
        online: pc['online'] === true,
      }));
  }

  /** `ms` ends (and cancels) the request sooner, for a search that is retried instead of awaited. */
  async scan(slug: string, ms: number = TV_ADD_DEADLINES_MS.scan): Promise<{ status: AddScanStatus; items: AddFoundTv[] }> {
    const dto = await firstValueFrom(
      this.http
        .get<{ status?: unknown; items?: unknown }>(`${BASE}/tvs/nearby`, { params: { agent: slug } })
        .pipe(timeout(ms)),
    );
    const known = ['ok', 'offline', 'unsupported', 'busy'] as const;
    const status = known.find((value) => value === dto?.status) ?? 'failed';
    const items = (
      Array.isArray(dto?.items) ? (dto.items as Record<string, unknown>[]) : []
    ).flatMap((tv): AddFoundTv[] =>
      typeof tv?.['id'] === 'string' && ADD_TV_KINDS.includes(tv['kind'] as AddTvKind)
        ? [
            {
              id: tv['id'],
              kind: tv['kind'] as AddTvKind,
              name: typeof tv['name'] === 'string' ? tv['name'] : null,
              controlled: tv['controlled'] === true,
            },
          ]
        : [],
    );
    return { status, items };
  }

  /** O PC passa a controlar a TV achada com este id (só o id opaco da procura vai à API). */
  async select(slug: string, tvId: string): Promise<AddSelectStatus> {
    const dto = await firstValueFrom(
      within(
        this.http.post<{ status?: unknown }>(`${BASE}/tvs/nearby/select`, { agentSlug: slug, tvId }),
        TV_ADD_DEADLINES_MS.scan,
      ),
    );
    const known = ['ok', 'offline', 'unsupported', 'not_found'] as const;
    return known.find((value) => value === dto?.status) ?? 'failed';
  }

  async create(slug: string, name: string): Promise<AddCreated> {
    const dto = await firstValueFrom(
      within(
        this.http.post<Record<string, unknown>>(`${BASE}/tvs`, { agentSlug: slug, name }),
        TV_ADD_DEADLINES_MS.create,
      ),
    );
    if (typeof dto?.['id'] !== 'string') throw new Error('TV em formato inesperado.');
    return { id: dto['id'] };
  }

  /**
   * O "Permitir" desta TV ainda é pedido, segundo a lista do administrador? `null` quando a TV não está nela: isso não
   * diz nada do aceite.
   */
  async permissionNeeded(tvId: string): Promise<boolean | null> {
    const dto = await firstValueFrom(
      within(this.http.get<{ items?: unknown }>(`${BASE}/tvs`), TV_ADD_DEADLINES_MS.read),
    );
    if (!Array.isArray(dto?.items)) throw new Error('Lista de TVs em formato inesperado.');
    const item = dto.items.find(
      (entry: unknown) =>
        !!entry && typeof entry === 'object' && (entry as Record<string, unknown>)['id'] === tvId,
    ) as Record<string, unknown> | undefined;
    return item ? item['permissionNeeded'] === true : null;
  }

  /** The PC says this TV has no finished pairing (`not_paired`). Only an explicit report counts, not a TV that is off. */
  async notPaired(tvId: string): Promise<boolean> {
    const dto = await firstValueFrom(
      within(
        this.http.get<unknown>(`${BASE}/state`, { params: { tvId } }),
        TV_ADD_DEADLINES_MS.read,
      ),
    );
    const state = parseState(dto);
    if (!state) throw new Error('Unexpected TV state format.');
    return state.connection === 'not_paired';
  }

  /** Sem `code` a Android TV mostra o código na tela; com ele o pareamento termina. O código vai só no corpo. */
  async pair(tvId: string, code?: string): Promise<void> {
    await firstValueFrom(
      within(
        this.http.post(`${BASE}/pair`, code === undefined ? {} : { code }, { params: { tvId } }),
        TV_ADD_DEADLINES_MS.pair,
      ),
    );
  }

  async cancelPair(tvId: string): Promise<void> {
    await firstValueFrom(this.http.post(`${BASE}/pair`, { cancel: true }, { params: { tvId } }));
  }
}
