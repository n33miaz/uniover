import { HttpClient } from '@angular/common/http';
import { Injectable, Injector, computed, inject } from '@angular/core';
import type { components } from '../../../core/api/generated/schema';
import { APP_CONFIG } from '../../../core/config/app-config';
import { TvAccess } from './tv-access';
import { TvApi } from './tv-api';
import { TV_INPUTS_CAPABILITY } from './tv-extras';
import { TvJoined } from './tv-joined';
import { TvSelection } from './tv-selection';
import { nothingSent, phoneCommandFailure, phoneErrorCode } from './transport/phone-errors';
import { type PhoneTv, PhoneTvs, isPhoneTv } from './transport/phone-tvs';

const BASE = `${APP_CONFIG.apiBase}/v1/tv/inputs`;
const KINDS = ['hdmi', 'av', 'antenna'] as const;

export type TvInputKind = (typeof KINDS)[number] | 'other';

/** Uma entrada que a TV disse ter. O nome é o que ela dá: só vai para a tela. */
export interface TvInput {
  readonly id: string;
  readonly kind: TvInputKind;
  readonly number: number | null;
  readonly name: string | null;
}

export interface TvInputList {
  readonly inputs: readonly TvInput[];
  /** O id da entrada na tela, ou `null` quando a TV não diz. */
  readonly current: string | null;
}

/** Lê a lista da API ou do app; o que não tem id fica de fora. */
export function parseInputs(value: unknown): TvInputList {
  const dto = (value ?? {}) as { inputs?: unknown; current?: unknown };
  const items = Array.isArray(dto.inputs) ? (dto.inputs as Record<string, unknown>[]) : [];
  return {
    inputs: items
      .filter((item) => typeof item?.['id'] === 'string')
      .map((item) => ({
        id: item['id'] as string,
        kind: KINDS.find((kind) => kind === item['kind']) ?? 'other',
        number: typeof item['number'] === 'number' ? item['number'] : null,
        name: typeof item['name'] === 'string' && item['name'].trim() ? item['name'].trim() : null,
      })),
    current: typeof dto.current === 'string' ? dto.current : null,
  };
}

/** O conector na TV ("HDMI 1", "AV", "Antena"); `null` para um tipo sem nome próprio. */
export function inputPort(input: TvInput): string | null {
  const number = input.number;
  switch (input.kind) {
    case 'hdmi':
      return number === null ? 'HDMI' : `HDMI ${number}`;
    case 'av':
      return number === null ? 'AV' : `AV ${number}`;
    case 'antenna':
      return $localize`:@@tv.inputs.antenna:Antena`;
    case 'other':
      return null;
  }
}

/** O que a linha mostra: o nome que a TV dá e, sem ele, o conector. */
export function inputLabel(input: TvInput): string {
  return input.name ?? inputPort(input) ?? $localize`:@@tv.inputs.other:Outra entrada`;
}

/**
 * As entradas da TV em uso e a troca para uma delas, pelo celular quando ele alcança a TV e, senão, pelo PC dela. Os dois
 * leem a lista na própria TV e usam os mesmos ids. O que o celular não chegou a enviar vai pelo PC, como nas teclas.
 */
@Injectable({ providedIn: 'root' })
export class TvInputs {
  private readonly injector = inject(Injector);
  private readonly access = inject(TvAccess);
  private readonly selection = inject(TvSelection);
  private readonly joined = inject(TvJoined);
  private readonly phones = inject(PhoneTvs);

  /** Quem controla a TV sabe ler as entradas dela: o botão abre a folha. */
  readonly listable = computed(
    () =>
      this.access.control() &&
      (this.selection.selected()?.capabilities.includes(TV_INPUTS_CAPABILITY) === true ||
        this.phone(this.selection.tvId()) !== null),
  );

  /** A tecla que abre o menu de entradas da própria TV existe nela. */
  readonly menuKey = computed(
    () => this.access.inputs() || (this.access.control() && isPhoneTv(this.selection.tvId())),
  );

  async list(): Promise<TvInputList> {
    return parseInputs(
      await this.ask(
        (tv) => this.phones.plugin()!.inputs!({ id: tv.nativeId }),
        (tvId) => this.post('refresh', null, tvId),
      ),
    );
  }

  async select(input: string): Promise<void> {
    const body: components['schemas']['SelectTvInputRequest'] = { inputId: input };
    await this.ask(
      (tv) => this.phones.plugin()!.selectInput!({ id: tv.nativeId, input }),
      (tvId) => this.post('select', body, tvId),
    );
  }

  private phone(tvId: string | null): PhoneTv | null {
    const tv = this.phones.find(tvId);
    if (!tv?.features.includes('inputs') || !this.phones.plugin()?.inputs) return null;
    return tv.status.reachable || isPhoneTv(tv.tvId) ? tv : null;
  }

  private async ask(
    byPhone: (tv: PhoneTv) => Promise<unknown>,
    byPc: (tvId: string | null) => Promise<unknown>,
  ): Promise<unknown> {
    // The TV of the tap, even if the person picks another one meanwhile.
    const tvId = this.selection.tvId();
    const tv = this.phone(tvId);
    if (tv) {
      try {
        return await byPhone(tv);
      } catch (error) {
        const code = phoneErrorCode(error);
        if (isPhoneTv(tvId) || !nothingSent(code)) throw phoneCommandFailure(code);
      }
    } else if (isPhoneTv(tvId)) {
      throw phoneCommandFailure('unsupported');
    }
    // O PC só abre o ADB da TV com alguém diante da tela dela no app.
    await this.injector
      .get(TvApi)
      .presence()
      .catch(() => undefined);
    return byPc(tvId);
  }

  private post(path: string, body: unknown, tvId: string | null): Promise<unknown> {
    return this.joined.send(
      this.injector
        .get(HttpClient)
        .post<unknown>(`${BASE}/${path}`, body, tvId ? { params: { tvId } } : {}),
    );
  }
}
