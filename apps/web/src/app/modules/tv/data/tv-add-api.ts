import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, firstValueFrom, timeout } from 'rxjs';
import { FOLLOWS_JOINED } from '../../../core/api/tv-join';
import { problemOf } from '../../../core/auth/api-problem';
import type { TvDiscoveryV1BodyTvsItemKind } from '../../../core/api/generated/agent/tv_discovery_v1';
import { APP_CONFIG } from '../../../core/config/app-config';
import { SessionState } from '../../../core/session/session-state';
import { PhonePairing } from './transport/phone-pairing';
import { PhoneTvs, familyKind } from './transport/phone-tvs';
import { type TvKind, type TvSummary, parseState, parseTv } from './tv-types';

const BASE = `${APP_CONFIG.apiBase}/v1/tv`;

/**
 * How long each step waits for the API before it shows an error instead of a spinner. The scan and the Android pairing
 * wait longer than the API waits for the PC (30 s, plus 2 s for the list), so a late PC answer still arrives.
 */
export const TV_ADD_DEADLINES_MS = {
  scan: 45_000,
  pair: 45_000,
  create: 30_000,
  read: 15_000,
} as const;

/** Ends the request with an error (and cancels it) when the API does not answer in `ms`. */
const within = <T>(request: Observable<T>, ms: number): Observable<T> => request.pipe(timeout(ms));

/** O próprio celular na lista dos PCs: no app ele procura e pareia a TV sem PC nenhum. */
export const PHONE_PC = 'phone:';

/** Um PC pareado que pode controlar uma TV (o `TvAgentChoice` da API). */
export interface AddPc {
  readonly slug: string;
  readonly name: string;
  readonly online: boolean;
  /** Only for an account that is not the administrator: the TV this PC drives, or `null` when it has none. */
  readonly tvId?: string | null;
  /** The PC is of another account, which shared it with this one. Absent: it is of the account itself. */
  readonly shared?: boolean;
  /** Only for a shared PC: it already controls a TV, so it can be seen and not used. */
  readonly inUse?: boolean;
  /** It is connected and takes the permission of a phone; one that is on without it needs an update. */
  readonly takesPermission?: boolean;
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

/** A TV of this phone, as the account receives it. */
export interface AddFromPhone {
  readonly name: string;
  readonly family: TvKind;
  /** Which TV it is in this account, from the app. */
  readonly deviceHash: string;
  /** The person said that it is not the TV the account already has. */
  readonly separate?: true;
}

/**
 * How registering a TV without a PC ended: in the account, already there (`known`, the person tells if it is the same one),
 * refused, or with no answer that says anything (`later`: the same request may work another time).
 */
export type AddRegistration =
  | { readonly outcome: 'added'; readonly tv: TvSummary }
  | { readonly outcome: 'known'; readonly tvId: string }
  | { readonly outcome: 'refused' | 'later' };

function registrationFailure(error: unknown): AddRegistration {
  const problem = problemOf(error);
  if (
    !problem ||
    problem.isNetwork ||
    problem.status >= 500 ||
    [401, 429].includes(problem.status)
  ) {
    return { outcome: 'later' };
  }
  const tvId = (error as { error?: { tvId?: unknown } | null }).error?.tvId;
  return problem.kind === 'tv-already-registered' && typeof tvId === 'string'
    ? { outcome: 'known', tvId }
    : { outcome: 'refused' };
}

/**
 * As rotas do passo a passo "Conectar nova TV": os PCs, as TVs que um PC acha na rede (`tv.discover.v1`), criar a TV
 * ligada ao PC (pede a passkey) e parear a Android TV (`tv.pair.v1`). As outras contas só alcançam os PCs que elas mesmas
 * parearam e os compartilhados com elas.
 */
@Injectable({ providedIn: 'root' })
export class TvAddApi {
  private readonly http = inject(HttpClient);
  private readonly session = inject(SessionState);
  private readonly phones = inject(PhoneTvs);
  private readonly pairing = inject(PhonePairing);

  /**
   * Who may connect a TV: this phone first, inside an app that controls TVs, and then the PCs. Without the server the
   * phone still can.
   */
  async pcs(): Promise<AddPc[]> {
    if (this.phones.present) await this.phones.start();
    if (!this.phones.available()) return this.agents();
    const phone = {
      slug: PHONE_PC,
      name: $localize`:@@tv.add.pc.phone:Este celular`,
      online: true,
    };
    return [phone, ...(await this.agents().catch(() => []))];
  }

  /** Puts a TV this phone paired in the account, with no PC. Never fails: the outcome says what to do. */
  async register(tv: AddFromPhone): Promise<AddRegistration> {
    try {
      const dto = await firstValueFrom(
        within(
          this.http.post<unknown>(`${BASE}/tvs`, tv, { params: FOLLOWS_JOINED }),
          TV_ADD_DEADLINES_MS.create,
        ),
      );
      const added = parseTv(dto);
      return added ? { outcome: 'added', tv: added } : { outcome: 'refused' };
    } catch (error) {
      return registrationFailure(error);
    }
  }

  /** The PCs of the person and the ones shared with them, for any account: no TV of another person is told. */
  reachablePcs(): Promise<AddPc[]> {
    return this.agents(true);
  }

  /**
   * The administrator reads the PCs from the TV settings; the other accounts, only their own, with the TV of each one, and
   * those shared with them.
   */
  private async agents(own = this.session.isGuest()): Promise<AddPc[]> {
    const dto = await firstValueFrom(
      this.http.get<{ agents?: unknown }>(`${BASE}/config${own ? '/agent' : ''}`),
    );
    const agents = Array.isArray(dto?.agents) ? (dto.agents as Record<string, unknown>[]) : [];
    return agents
      .filter((pc) => typeof pc?.['slug'] === 'string')
      .map((pc) => ({
        slug: pc['slug'] as string,
        name: typeof pc['name'] === 'string' ? pc['name'] : (pc['slug'] as string),
        online: pc['online'] === true,
        ...(own ? { tvId: typeof pc['tvId'] === 'string' ? pc['tvId'] : null } : {}),
        ...(own && pc['takesPermission'] === true ? { takesPermission: true } : {}),
        ...(own && pc['shared'] === true ? { shared: true, inUse: pc['inUse'] === true } : {}),
      }));
  }

  /** `ms` ends (and cancels) the request sooner, for a search that is retried instead of awaited. */
  async scan(
    slug: string,
    ms: number = TV_ADD_DEADLINES_MS.scan,
  ): Promise<{ status: AddScanStatus; items: AddFoundTv[] }> {
    if (slug === PHONE_PC) return { status: 'ok', items: await this.nearPhone() };
    const dto = await firstValueFrom(
      this.http
        .get<{ status?: unknown; items?: unknown }>(`${BASE}/tvs/nearby`, {
          params: { agent: slug },
        })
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

  /** The TVs this phone sees. None is "controlled": pairing the phone changes nothing on any PC. */
  private async nearPhone(): Promise<AddFoundTv[]> {
    return (await this.pairing.search()).flatMap((tv): AddFoundTv[] => {
      const kind = familyKind(tv.family);
      return kind ? [{ id: tv.id, kind, name: tv.name ?? null, controlled: false }] : [];
    });
  }

  /** O PC passa a controlar a TV achada com este id (só o id opaco da procura vai à API). */
  async select(slug: string, tvId: string): Promise<AddSelectStatus> {
    const dto = await firstValueFrom(
      within(
        this.http.post<{ status?: unknown }>(`${BASE}/tvs/nearby/select`, {
          agentSlug: slug,
          tvId,
        }),
        TV_ADD_DEADLINES_MS.scan,
      ),
    );
    const known = ['ok', 'offline', 'unsupported', 'not_found'] as const;
    return known.find((value) => value === dto?.status) ?? 'failed';
  }

  async create(slug: string, name: string): Promise<AddCreated> {
    const dto = await firstValueFrom(
      within(
        this.http.post<Record<string, unknown>>(
          `${BASE}/tvs`,
          { agentSlug: slug, name },
          { params: FOLLOWS_JOINED },
        ),
        TV_ADD_DEADLINES_MS.create,
      ),
    );
    if (typeof dto?.['id'] !== 'string') throw new Error('TV em formato inesperado.');
    return { id: dto['id'] };
  }

  /**
   * O "Permitir" desta TV ainda é pedido, segundo a lista de TVs da conta? `null` quando a TV não está nela: isso não
   * diz nada do aceite.
   */
  async permissionNeeded(tvId: string): Promise<boolean | null> {
    const dto = await firstValueFrom(
      within(
        this.http.get<{ items?: unknown }>(`${BASE}/tvs`, { params: FOLLOWS_JOINED }),
        TV_ADD_DEADLINES_MS.read,
      ),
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
