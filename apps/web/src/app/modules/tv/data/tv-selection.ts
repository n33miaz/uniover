import { DOCUMENT } from '@angular/common';
import { Injectable, computed, effect, inject, linkedSignal, untracked } from '@angular/core';
import { SessionState } from '../../../core/session/session-state';
import { noteTvsWithoutPc } from './transport/phone-tvs';
import { oneOfEach } from './tv-same';
import { TvSummary, parseTvs } from './tv-types';

/** Onde fica, por conta, a TV em uso neste aparelho. */
export const TV_SELECTED_KEY = 'uniover.tv.selected';

export function tvSelectedStorageKey(accountId: string): string {
  return `${TV_SELECTED_KEY}.${encodeURIComponent(accountId)}`;
}

/** Where the last list of TVs the server gave is, per account. */
export function tvListStorageKey(accountId: string): string {
  return `uniover.tv.list.${encodeURIComponent(accountId)}`;
}

/**
 * A TV guardada. `isDefault` vai junto para as preferências e o último estado acharem a chave certa antes de a lista
 * de TVs chegar (sem rede, por exemplo): a TV padrão sempre usou as chaves de antes de haver várias.
 */
interface StoredSelection {
  readonly id: string;
  readonly isDefault: boolean;
  /** There is no PC behind it, so nothing about it goes to the server even before the list arrives. */
  readonly appOnly?: boolean;
}

function parseStored(raw: unknown): StoredSelection | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  return typeof value['id'] === 'string' && value['id'] !== ''
    ? {
        id: value['id'],
        isDefault: value['isDefault'] === true,
        ...(value['appOnly'] === true && { appOnly: true }),
      }
    : null;
}

/**
 * Qual TV a tela controla. Guarda a lista das TVs que a conta vê (o `TvStore` a atualiza) e a TV em uso, que fica neste
 * aparelho, em chave própria por conta. Não depende do `TvStore` nem das permissões, para o cliente HTTP, as
 * preferências e o controle de acesso poderem consultá-la sem ciclo.
 *
 * A regra central: **conhecida a lista, toda chamada leva o `tvId` da TV em uso, mesmo que ela seja a única.** A lista do
 * aparelho pode estar atrasada, e só o id garante que o comando vai à TV que está na tela. Sem lista e sem nada guardado
 * não vai id, e a API escolhe. A TV em uso só muda quando a pessoa escolhe outra ou quando ela sai da lista; aí vale a
 * padrão (ou a primeira da lista, que a API já ordena com a padrão na frente).
 */
@Injectable({ providedIn: 'root' })
export class TvSelection {
  private readonly session = inject(SessionState);
  private readonly storage = this.openStorage();

  /**
   * As TVs que a conta vê. Volta a `null` quando a conta da sessão muda (A sai e B entra sem recarregar a página): a lista é
   * de quem a pediu, e com ela de A, as chamadas de B levariam o `tvId` de uma TV que ele talvez nem veja.
   */
  private readonly _tvs = linkedSignal<string | null, readonly TvSummary[] | null>({
    source: () => this.session.accountId(),
    computation: () => null,
  });
  private readonly stored = linkedSignal<string | null, StoredSelection | null>({
    source: () => this.session.accountId(),
    computation: (accountId) => this.read(accountId),
  });

  /** The TV `prefer` asked for, until a list brings it. */
  private received: string | null = null;

  /** As TVs que a conta vê; `null` enquanto a lista não chegou (ou se a rota falhou). */
  readonly tvs = this._tvs.asReadonly();

  /** Há mais de uma TV: só então o título vira seletor. */
  readonly multiple = computed(() => oneOfEach(this._tvs() ?? [], () => false).length > 1);

  /** A TV em uso: a guardada, se ainda existe; senão a padrão, ou a primeira. `null` sem lista. */
  readonly selected = computed<TvSummary | null>(() => {
    const list = this._tvs();
    if (!list || list.length === 0) return null;
    const wanted = this.stored()?.id;
    return (
      list.find((tv) => tv.id === wanted) ?? list.find((tv) => tv.isDefault) ?? list[0] ?? null
    );
  });

  /**
   * O `tvId` que vai nas chamadas e no fluxo de eventos. Antes da lista chegar vale a TV guardada (o fluxo abre já
   * na TV certa, sem reabrir); com a lista, a TV em uso. `null`: ainda não se sabe qual é, ou a conta não vê nenhuma.
   */
  readonly tvId = computed<string | null>(() => {
    if (this._tvs() === null) return this.stored()?.id ?? null;
    return this.selected()?.id ?? null;
  });

  /**
   * Chave das escolhas por TV (preferências, último estado): `null` para a TV padrão, que mantém as chaves de antes de
   * haver várias (nada se perde nem se copia), e o id para as outras.
   */
  readonly scope = computed<string | null>(() => {
    const selected = this.selected();
    if (selected) return selected.isDefault ? null : selected.id;
    const stored = this.stored();
    return stored && !stored.isDefault ? stored.id : null;
  });

  constructor() {
    this.tellWithoutPc();
    effect(() => {
      this.session.accountId();
      untracked(() => this.tellWithoutPc());
    });
  }

  /** Which TVs only a phone reaches: those of the list or, before it, the one in use when it was kept. */
  private tellWithoutPc(): void {
    const list = this._tvs() ?? [this.stored()];
    noteTvsWithoutPc(list.flatMap((tv) => (tv?.appOnly ? [tv.id] : [])));
  }

  /**
   * Põe a lista das TVs visíveis e guarda a TV em uso, para uma TV que apareça depois não tomar o lugar dela. Vazia =
   * nenhuma: a guardada não se apaga, a TV pode voltar.
   */
  setTvs(list: readonly TvSummary[] | null): void {
    this._tvs.set(list);
    const inUse = this.selected();
    // A TV just received may not be in a list from before: it is still the one wanted.
    const waiting = this.received !== null && this.received === this.stored()?.id;
    if (inUse && !(waiting && inUse.id !== this.received)) {
      this.received = null;
      this.remember(inUse);
    }
    this.tellWithoutPc();
  }

  /** The TV `id` is, from now on, `tv` of the account: in its place in the list, and still in use if it was. */
  replace(id: string, tv: TvSummary): void {
    if (this.stored()?.id === id) this.remember(tv);
    const list = this._tvs();
    if (list) {
      const others = list.filter((item) => item.id !== id && item.id !== tv.id);
      const known = list.find((item) => item.id === tv.id);
      const at = list.findIndex((item) => item.id === (known ?? { id }).id);
      others.splice(at < 0 ? others.length : at, 0, known ?? tv);
      this.setTvs(others);
    }
    const last = this.lastList();
    if (!last.some((item) => item.id === tv.id)) this.keepList([...last, tv]);
    this.tellWithoutPc();
  }

  /** The last list the server gave this account on this device; empty without one. */
  lastList(): readonly TvSummary[] {
    const accountId = this.session.accountId();
    if (!accountId) return [];
    try {
      return parseTvs(JSON.parse(this.storage?.getItem(tvListStorageKey(accountId)) ?? '')) ?? [];
    } catch {
      return [];
    }
  }

  /** Keeps the list the server just gave, for `lastList`. */
  keepList(items: readonly TvSummary[]): void {
    const accountId = this.session.accountId();
    if (!accountId) return;
    try {
      this.storage?.setItem(tvListStorageKey(accountId), JSON.stringify({ items }));
    } catch {
      // no storage: the next opening waits for the server
    }
  }

  /** A pessoa escolheu uma TV da lista; ignora um id que não está nela. */
  select(id: string): void {
    const tv = this._tvs()?.find((item) => item.id === id);
    if (tv) this.remember(tv);
  }

  /** Uma TV que a conta acabou de receber: fica em uso assim que a lista a trouxer, mesmo que ainda não esteja nela. */
  prefer(id: string): void {
    this.received = id;
    this.remember(this._tvs()?.find((item) => item.id === id) ?? { id, isDefault: false });
  }

  private remember(tv: StoredSelection): void {
    const current = this.stored();
    const appOnly = tv.appOnly === true;
    if (
      current?.id === tv.id &&
      current.isDefault === tv.isDefault &&
      (current.appOnly === true) === appOnly
    ) {
      return;
    }
    const next: StoredSelection = {
      id: tv.id,
      isDefault: tv.isDefault,
      ...(appOnly && { appOnly }),
    };
    this.stored.set(next);
    this.write(this.session.accountId(), next);
  }

  private openStorage(): Storage | null {
    try {
      return inject(DOCUMENT).defaultView?.localStorage ?? null;
    } catch {
      return null; // armazenamento bloqueado (modo privado, política do navegador)
    }
  }

  private read(accountId: string | null): StoredSelection | null {
    if (!accountId) return null;
    try {
      const raw = this.storage?.getItem(tvSelectedStorageKey(accountId));
      return parseStored(raw ? JSON.parse(raw) : null);
    } catch {
      return null; // JSON corrompido ou armazenamento bloqueado: começa sem escolha
    }
  }

  private write(accountId: string | null, value: StoredSelection): void {
    if (!accountId) return;
    try {
      this.storage?.setItem(tvSelectedStorageKey(accountId), JSON.stringify(value));
    } catch {
      // sem espaço ou bloqueado: a escolha vale só até recarregar
    }
  }
}
