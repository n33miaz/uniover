import { DOCUMENT } from '@angular/common';
import { Injectable, computed, effect, inject, linkedSignal, signal } from '@angular/core';
import { SessionState } from '../../../core/session/session-state';
import { isExtraKey, MAIN_EXTRAS_MAX } from './tv-extras';
import { tvTitle } from './tv-name';
import { TvSelection } from './tv-selection';
import { TvKey, TvSummary } from './tv-types';
import { TvApi } from './tv-api';
import {
  KEY_SCALE,
  TV_BUTTON_SIZES,
  TV_PAD_SPEEDS,
  TV_PILL_LAYOUTS,
  TV_START_PAGES,
  type TvButtonSize,
  type TvPadSpeed,
  type TvPillLayout,
  type TvStartPage,
} from './tv-prefs-types';

export {
  KEY_SCALE,
  TV_BUTTON_SIZES,
  TV_PAD_SPEEDS,
  TV_PILL_LAYOUTS,
  TV_START_PAGES,
} from './tv-prefs-types';
export type {
  TvButtonSize,
  TvPadSpeed,
  TvPillLayout,
  TvStartPage,
} from './tv-prefs-types';

export const TV_PREFS_KEY = 'uniover.tv.prefs.v2';
/**
 * Quanto a gravação do apelido espera a digitação parar: uma tecla por vez não vira uma gravação por letra, mesmo com o
 * servidor respondendo entre elas. As outras escolhas (toques) gravam na hora; fechar o campo (`flush`) também.
 */
export const TV_LAYOUT_TEXT_SAVE_DELAY_MS = 600;

/**
 * Chave das escolhas de uma conta numa TV. A TV padrão (`tvId` nulo) segue na chave de sempre, para nada do que já estava
 * guardado se perder; cada outra TV tem a sua, dentro da conta (as preferências são por conta **e** por TV).
 */
export function tvPrefsStorageKey(accountId: string, tvId: string | null = null): string {
  const base = `${TV_PREFS_KEY}.${encodeURIComponent(accountId)}`;
  return tvId ? `${base}.tv.${encodeURIComponent(tvId)}` : base;
}
/**
 * O que cabe no cabeçalho: o nome usa até duas linhas na coluna do meio, que no 390 é a tela menos duas colunas
 * iguais de 94 px (os dois botões da esquerda; à direita o desligar e o ponto de estado cabem na mesma largura). O
 * limite de 20 letras vem de quando a coluna era mais estreita (medido então: 20 cabiam inteiras, 21 passavam de duas
 * linhas); com a coluna de agora sobra espaço, e o limite foi mantido para não mudar o que a pessoa pode digitar.
 */
export const TV_NAME_MAX = 20;

export interface TvPrefsValue {
  /** Apelido da TV como foi digitado (limitado, sem aparar: o espaço no meio da digitação não pode sumir). */
  readonly name: string;
  readonly buttonSize: TvButtonSize;
  readonly showMedia: boolean;
  readonly showChannel: boolean;
  readonly vibration: boolean;
  /** A tela do celular segue acesa enquanto o controle da TV está à vista. */
  readonly keepAwake: boolean;
  /**
   * As páginas do palco além das direções: o teclado numérico e o touchpad. Desligadas de início; como a vibração, são
   * da pessoa neste aparelho e nunca entram na disposição comum (a API da disposição recusa campos que não conhece).
   */
  readonly showNumbers: boolean;
  readonly showTouchpad: boolean;
  /** O nome de cada app embaixo do ícone, na fileira do controle. Como o logo inteiro, é gosto da pessoa neste aparelho. */
  readonly showAppNames: boolean;
  /** O logo do app inteiro, com folga em volta, em vez de encher o azulejo e perder as bordas. */
  readonly wholeLogo: boolean;
  readonly startPage: TvStartPage;
  readonly padSpeed: TvPadSpeed;
  /** Ausente nas escolhas guardadas antes de existir: lê-se como `sides`, a disposição que sempre foi. */
  readonly pillLayout: TvPillLayout;
  /**
   * Os botões extras que a pessoa escolheu para a tela principal, na ordem. `null` (o padrão) deixa os mais importantes
   * da TV preencherem os espaços vazios; ausente nas escolhas guardadas antes de existir.
   */
  readonly extraKeys: readonly TvKey[] | null;
  /** Sugestões de atalho que a pessoa removeu (as chaves do catálogo); ausente nas escolhas de antes, lê-se como vazio. */
  readonly dismissedSuggestions: readonly string[];
}

/** As escolhas que ficam com a pessoa e o aparelho, fora do documento comum da disposição. */
export const TV_PERSONAL_KEYS = [
  'vibration',
  'keepAwake',
  'showNumbers',
  'showTouchpad',
  'showAppNames',
  'wholeLogo',
] as const;
type TvPersonalKey = (typeof TV_PERSONAL_KEYS)[number];

/** Documento comum; a vibração, as páginas do palco e o jeito dos ícones dos apps continuam vinculadas à pessoa e ao aparelho. */
export type TvLayoutValue = Omit<TvPrefsValue, TvPersonalKey>;

export function tvLayoutCacheKey(tvId: string): string {
  return `uniover.tv.layout.v1.${encodeURIComponent(tvId)}`;
}

function tvLayoutLastKey(accountId: string): string {
  return `uniover.tv.layout.last.${encodeURIComponent(accountId)}`;
}

function tvLayoutPendingKey(tvId: string): string {
  return `uniover.tv.layout.pending.${encodeURIComponent(tvId)}`;
}

function layoutOf(value: TvPrefsValue): TvLayoutValue {
  return {
    name: value.name,
    buttonSize: value.buttonSize,
    showMedia: value.showMedia,
    showChannel: value.showChannel,
    startPage: value.startPage,
    padSpeed: value.padSpeed,
    pillLayout: value.pillLayout,
    extraKeys: value.extraKeys,
    dismissedSuggestions: value.dismissedSuggestions,
  };
}

/** Os padrões das escolhas visuais: o apelido não é uma delas, e nenhum "restaurar padrão" mexe nele. */
const TV_VISUAL_DEFAULTS: Omit<TvPrefsValue, 'name'> = {
  buttonSize: 'comfortable',
  showMedia: true,
  showChannel: true,
  vibration: true,
  keepAwake: true,
  showNumbers: false,
  showTouchpad: false,
  showAppNames: false,
  wholeLogo: false,
  // A última vista na aba é o que o controle sempre fez; quem quer outra página fixa escolhe.
  startPage: 'last',
  padSpeed: 'normal',
  pillLayout: 'sides',
  extraKeys: null,
  dismissedSuggestions: [],
};

export const TV_PREFS_DEFAULTS: TvPrefsValue = { name: '', ...TV_VISUAL_DEFAULTS };

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

function flag(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

// eslint-disable-next-line no-control-regex
const CONTROL_TEXT = /[\u0000-\u001f\u007f-\u009f]/;

/** Teto da lista de sugestões removidas: o catálogo é curto, e o armazenamento não pode crescer sem limite. */
const DISMISSED_MAX = 20;

function keys(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  const text = value.filter(
    (item): item is string =>
      typeof item === 'string' && item !== '' && item.length <= 100 && !CONTROL_TEXT.test(item),
  );
  return [...new Set(text)].slice(0, DISMISSED_MAX);
}

/** A lista de botões extras guardada: só os que o app conhece, sem repetir e até o que cabe na tela principal. */
function extras(value: unknown): readonly TvKey[] | null {
  if (!Array.isArray(value)) return null;
  return [...new Set(value.filter(isExtraKey))].slice(0, MAIN_EXTRAS_MAX);
}

/** Valida o que veio do armazenamento campo a campo: um valor estragado volta ao padrão sem derrubar os outros. */
function parsePrefs(raw: unknown): TvPrefsValue {
  const stored = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const defaults = TV_PREFS_DEFAULTS;
  return {
    name:
      typeof stored['name'] === 'string' && !CONTROL_TEXT.test(stored['name'])
        ? stored['name'].slice(0, TV_NAME_MAX)
        : defaults.name,
    buttonSize: oneOf(stored['buttonSize'], TV_BUTTON_SIZES, defaults.buttonSize),
    showMedia: flag(stored['showMedia'], defaults.showMedia),
    showChannel: flag(stored['showChannel'], defaults.showChannel),
    vibration: flag(stored['vibration'], defaults.vibration),
    keepAwake: flag(stored['keepAwake'], defaults.keepAwake),
    showNumbers: flag(stored['showNumbers'], defaults.showNumbers),
    showTouchpad: flag(stored['showTouchpad'], defaults.showTouchpad),
    showAppNames: flag(stored['showAppNames'], defaults.showAppNames),
    wholeLogo: flag(stored['wholeLogo'], defaults.wholeLogo),
    startPage: oneOf(stored['startPage'], TV_START_PAGES, defaults.startPage),
    padSpeed: oneOf(stored['padSpeed'], TV_PAD_SPEEDS, defaults.padSpeed),
    pillLayout: oneOf(stored['pillLayout'], TV_PILL_LAYOUTS, defaults.pillLayout),
    extraKeys: extras(stored['extraKeys']),
    dismissedSuggestions: keys(stored['dismissedSuggestions']),
  };
}

/**
 * Preferências do controle da TV: o dono define uma base no servidor, com cópia local para abrir sem rede. A convidada
 * guarda ajustes por conta e por TV neste aparelho; a vibração é sempre pessoal. A TV padrão mantém a chave antiga.
 * A chave ainda mais antiga não identificava a conta que a gravou, então fica preservada e inerte:
 * atribuí-la à primeira pessoa que entrar poderia expor escolhas de outra conta.
 * Nunca guarda dado sensível; sem armazenamento (modo privado) a escolha vale até recarregar.
 */
@Injectable({ providedIn: 'root' })
export class TvPrefs {
  /** Nome mostrado quando o apelido está vazio. */
  readonly defaultName = $localize`:@@tv.header.name:TV`;

  private readonly session = inject(SessionState);
  private readonly selection = inject(TvSelection);
  private readonly api = inject(TvApi);
  private readonly storage = this.openStorage();
  /** A conta e a TV (nula = a padrão) de quem são as escolhas de agora; trocar de TV troca todas elas. */
  private readonly owner = computed(
    () => {
      const accountId = this.session.accountId();
      const selected = this.selection.selected();
      const offline = !selected && this.selection.tvs() === null;
      // Sem a lista: vale a TV escolhida guardada pela seleção; quem nunca escolheu (uma TV só) usa a última vista.
      const stored = offline ? this.selection.tvId() : null;
      const last = offline && !stored ? this.readLast(accountId) : null;
      return {
        accountId,
        // Chave local das escolhas pessoais: nula na TV padrão, que mantém a chave de antes de haver várias.
        tvId: last ? (last.isDefault ? null : last.id) : this.selection.scope(),
        // Id da TV no servidor (dono da base).
        serverId: selected?.id ?? stored ?? last?.id ?? null,
        role: this.session.role(),
      };
    },
    // A lista de TVs é atualizada com objetos novos; só trocar de conta, de TV ou de papel pode reiniciar as escolhas.
    {
      equal: (a, b) =>
        a.accountId === b.accountId &&
        a.tvId === b.tvId &&
        a.serverId === b.serverId &&
        a.role === b.role,
    },
  );
  private readonly personal = linkedSignal<
    { accountId: string | null; tvId: string | null; serverId: string | null; role: string | null },
    Partial<TvPrefsValue>
  >({
    source: () => this.owner(),
    computation: ({ accountId, tvId }) => this.readPersonal(accountId, tvId),
  });
  private readonly base = linkedSignal<
    { accountId: string | null; tvId: string | null; serverId: string | null; role: string | null },
    TvLayoutValue | null
  >({
    source: () => this.owner(),
    computation: ({ serverId, role }) => this.readBase(serverId, role),
  });
  private readonly value = computed(() => {
    const { accountId, serverId, role } = this.owner();
    const personal = this.personal();
    const base = this.base();
    if (!serverId || !accountId || !role || (role === 'owner' && !base))
      return parsePrefs(personal);
    return parsePrefs({
      ...TV_PREFS_DEFAULTS,
      ...base,
      ...(role === 'guest' ? personal : personalOnly(personal)),
    });
  });
  private writes: Promise<void> = Promise.resolve();
  /** Gravações desta sessão por TV: uma leitura que começou antes de uma delas não vale como a mais nova. */
  private readonly revisions = new Map<string, number>();
  /** Leituras da base por TV: só a mais nova de cada uma vale. */
  private readonly reads = new Map<string, number>();
  /**
   * A disposição que o servidor devolveu nesta sessão, por TV. Toda gravação parte dela: sem ela (a leitura ainda não
   * voltou) uma mudança espera, porque a cópia local ou os padrões substituiriam o que os outros guardaram.
   */
  private readonly confirmed = new Map<string, TvLayoutValue>();
  /** Os campos que o dono mudou e o servidor ainda não confirmou, por TV (também guardados no aparelho). */
  private readonly edits = new Map<string, Partial<TvLayoutValue>>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Muda a cada escrita no aparelho: `nameOf` lê de novo os apelidos das outras TVs. */
  private readonly storedVersion = signal(0);

  constructor() {
    effect(() => {
      const selected = this.selection.selected();
      const accountId = this.session.accountId();
      if (selected && accountId) this.writeLast(accountId, selected.id, selected.isDefault);
    });
    effect(() => {
      const { accountId, serverId } = this.owner();
      // Cada lista nova de TVs (abrir o app, voltar a ter rede) é uma nova leitura da base e reenvia a gravação pendente.
      this.selection.tvs();
      if (accountId && serverId) void this.load(accountId, serverId);
    });
  }

  /** O apelido como foi guardado, com os espaços digitados (para o campo de edição). */
  readonly rawName = computed(() => this.value().name);
  /** O apelido aparado; vazio quando não há. */
  readonly name = computed(() => this.value().name.trim());
  /**
   * O que o cabeçalho mostra, na mesma regra da linha da TV no seletor: o apelido digitado no seletor de TV (`name`, o
   * que muda ao renomear ali; apagá-lo volta ao resto), senão o nome curto da TV (`tvTitle`: o apelido da TV, senão a
   * marca) e, por último, o nome padrão.
   */
  readonly title = computed(
    () =>
      this.name() ||
      tvTitle(this.selection.selected(), this.selection.tvs() ?? []) ||
      this.defaultName,
  );
  readonly buttonSize = computed(() => this.value().buttonSize);
  readonly keyScale = computed(() => KEY_SCALE[this.buttonSize()]);
  readonly showMedia = computed(() => this.value().showMedia);
  readonly showChannel = computed(() => this.value().showChannel);
  readonly vibration = computed(() => this.value().vibration);
  readonly keepAwake = computed(() => this.value().keepAwake);
  readonly showNumbers = computed(() => this.value().showNumbers);
  readonly showTouchpad = computed(() => this.value().showTouchpad);
  readonly showAppNames = computed(() => this.value().showAppNames);
  readonly wholeLogo = computed(() => this.value().wholeLogo);
  readonly startPage = computed(() => this.value().startPage);
  readonly padSpeed = computed(() => this.value().padSpeed);
  readonly pillLayout = computed(() => this.value().pillLayout);
  readonly extraKeys = computed(() => this.value().extraKeys);
  readonly dismissedSuggestions = computed(() => this.value().dismissedSuggestions);
  /** Alguma escolha difere do padrão (liga o "Restaurar padrão"). */
  readonly customized = computed(() =>
    this.owner().role === 'guest' && this.owner().serverId
      ? Object.keys(this.personal()).some((key) => key in TV_VISUAL_DEFAULTS)
      : !sameAsDefaults(this.value()),
  );

  /**
   * O apelido de uma TV guardado neste aparelho (aparado; vazio quando não há), pela mesma regra do título: o pessoal
   * da convidada, senão o da disposição comum. A TV em uso usa o valor de agora; as outras, o que ficou guardado delas.
   */
  nameOf(tv: TvSummary): string {
    const { accountId, serverId, role } = this.owner();
    if (tv.id === serverId) return this.name();
    this.storedVersion();
    if (role === 'guest') {
      const personal = this.readPersonal(accountId, tv.isDefault ? null : tv.id);
      if (personal.name !== undefined) return personal.name.trim();
    }
    return this.readBase(tv.id, role)?.name.trim() ?? '';
  }

  /** Manda já as mudanças que esperavam a digitação parar (o campo do apelido fechou). */
  flush(): void {
    for (const serverId of [...this.timers.keys()]) this.schedule(serverId, 0);
  }

  set(patch: Partial<TvPrefsValue>): void {
    this.apply(parsePrefs({ ...this.value(), ...patch }), patch);
  }

  /**
   * As escolhas visuais voltam ao padrão; o apelido da TV fica como está. Renomear não se faz mais pela folha
   * "Personalizar" (é pelo seletor de TV), então restaurar o padrão daqui não pode apagar o apelido: não sobraria
   * campo nenhum para digitá-lo de novo, e a gravação do dono levaria o apagão ao servidor.
   */
  reset(): void {
    if (this.owner().role === 'guest' && this.owner().serverId) {
      const { name } = this.personal();
      if (name === undefined) {
        this.personal.set({});
        this.removePersonal();
      } else {
        const { accountId, tvId } = this.owner();
        this.personal.set({ name });
        this.writePersonal(accountId, tvId, { name });
      }
    } else {
      this.apply({ ...TV_VISUAL_DEFAULTS, name: this.value().name }, TV_VISUAL_DEFAULTS);
    }
  }

  /**
   * The TV `from`, only of this phone, is now `to` of the account: what was chosen for it goes on. `fresh`: the account did
   * not have it, so the common layout goes too, and to the server; otherwise the one the account has is the one that counts.
   */
  move(from: string, to: string, fresh: boolean): void {
    const { accountId, role } = this.owner();
    if (!accountId) return;
    const waiting = this.timers.get(from);
    if (waiting !== undefined) clearTimeout(waiting);
    this.timers.delete(from);
    const base = fresh ? this.readBase(from, role) : null;
    if (base) {
      this.writeBase(to, base);
      if (role === 'owner') this.writeEdits(to, base);
    }
    this.edits.delete(from);
    try {
      const old = tvPrefsStorageKey(accountId, from);
      const personal = this.storage?.getItem(old);
      const own = tvPrefsStorageKey(accountId, to);
      if (personal && !this.storage?.getItem(own)) this.storage?.setItem(own, personal);
      for (const key of [old, tvLayoutCacheKey(from), tvLayoutPendingKey(from)]) {
        this.storage?.removeItem(key);
      }
    } catch {
      // No storage: there was nothing kept to carry.
    }
    this.storedVersion.update((version) => version + 1);
  }

  private apply(next: TvPrefsValue, patch: Partial<TvPrefsValue>): void {
    const { accountId, tvId, serverId, role } = this.owner();
    if (!serverId || !accountId || !role) {
      this.personal.set(next);
      this.writePersonal(accountId, tvId, next);
      return;
    }
    if (role === 'guest') {
      const sanitizedPatch = Object.fromEntries(
        Object.keys(patch).map((key) => [key, next[key as keyof TvPrefsValue]]),
      ) as Partial<TvPrefsValue>;
      const personal = { ...this.personal(), ...sanitizedPatch };
      this.personal.set(personal);
      this.writePersonal(accountId, tvId, personal);
      return;
    }
    const current = this.value();
    if (TV_PERSONAL_KEYS.some((key) => next[key] !== current[key])) {
      const personal = { ...this.personal(), ...personalOnly(next) };
      this.personal.set(personal);
      this.writePersonal(accountId, tvId, personal);
    }
    // Só os campos pedidos viram mudança: o resto continua o que o servidor tem, mesmo antes de a leitura voltar.
    const fields = LAYOUT_KEYS.filter((key) => Object.hasOwn(patch, key));
    if (fields.length === 0) return;
    const touched = pickLayout(layoutOf(next), fields);
    const shown = layoutOf(parsePrefs({ ...layoutOf(current), ...touched }));
    this.base.set(shown);
    this.writeBase(serverId, shown);
    this.writeEdits(serverId, { ...this.readEdits(serverId), ...touched });
    this.schedule(
      serverId,
      fields.every((key) => key === 'name') ? TV_LAYOUT_TEXT_SAVE_DELAY_MS : 0,
    );
  }

  /** Marca o envio das mudanças desta TV para daqui a `delay` ms (zero: já), trocando o que estava marcado. */
  private schedule(serverId: string, delay: number): void {
    const waiting = this.timers.get(serverId);
    if (waiting !== undefined) clearTimeout(waiting);
    this.timers.delete(serverId);
    if (delay > 0) {
      this.timers.set(
        serverId,
        setTimeout(() => this.schedule(serverId, 0), delay),
      );
      return;
    }
    this.writes = this.writes.then(() => this.send(serverId)).catch(() => undefined);
  }

  /**
   * Lê de novo a disposição e grava as mudanças por cima dela: o que outro aparelho guardou fica. Sem a confirmada não
   * manda nada: a leitura (`load`) aplica as mudanças quando voltar. Se a leitura daqui falha, a mudança segue pendente.
   * Uma fila só: várias mudanças rápidas viram uma gravação com a última.
   */
  private async send(serverId: string): Promise<void> {
    const confirmed = this.confirmed.get(serverId);
    if (!confirmed || !this.readEdits(serverId)) return;
    const latest = await this.api.layout(serverId);
    const edit = this.readEdits(serverId);
    if (!edit) return;
    // Grava mesmo quando os valores já batem: o documento guardado pode faltar campos (de antes de existirem).
    const body = layoutOf(parsePrefs({ ...(latest ?? confirmed), ...edit }));
    await this.api.saveLayout(serverId, body);
    this.revisions.set(serverId, (this.revisions.get(serverId) ?? 0) + 1);
    this.confirmed.set(serverId, body);
    this.clearEdits(serverId, edit);
    // A tela e a cópia local passam a mostrar o que veio do outro aparelho, sem perder o que mudou durante o envio.
    const shown = layoutOf(parsePrefs({ ...body, ...this.readEdits(serverId) }));
    if (this.owner().serverId === serverId && this.owner().role === 'owner') this.base.set(shown);
    this.writeBase(serverId, shown);
  }

  private openStorage(): Storage | null {
    try {
      return inject(DOCUMENT).defaultView?.localStorage ?? null;
    } catch {
      return null; // armazenamento bloqueado (modo privado, política do navegador)
    }
  }

  private readPersonal(accountId: string | null, tvId: string | null): Partial<TvPrefsValue> {
    if (!accountId) return {};
    try {
      const raw = this.storage?.getItem(tvPrefsStorageKey(accountId, tvId));
      if (!raw) return {};
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      const value = parsed as Record<string, unknown>;
      const sanitized = parsePrefs(value);
      return Object.fromEntries(
        Object.keys(TV_PREFS_DEFAULTS)
          .filter((key) => Object.hasOwn(value, key))
          .map((key) => [key, sanitized[key as keyof TvPrefsValue]]),
      ) as Partial<TvPrefsValue>;
    } catch {
      return {}; // JSON corrompido: volta ao padrão sem quebrar o controle
    }
  }

  private writePersonal(
    accountId: string | null,
    tvId: string | null,
    value: Partial<TvPrefsValue>,
  ): void {
    if (!accountId) return;
    try {
      this.storage?.setItem(tvPrefsStorageKey(accountId, tvId), JSON.stringify(value));
    } catch {
      // sem espaço ou bloqueado: a escolha vale só até recarregar
    }
    this.storedVersion.update((version) => version + 1);
  }

  private removePersonal(): void {
    const { accountId, tvId } = this.owner();
    if (!accountId) return;
    try {
      this.storage?.removeItem(tvPrefsStorageKey(accountId, tvId));
    } catch {
      // Sem armazenamento, a mudança ainda vale nesta sessão.
    }
    this.storedVersion.update((version) => version + 1);
  }

  /** A última disposição vista desta TV; para o dono, com as mudanças dele que o servidor ainda não confirmou. */
  private readBase(serverId: string | null, role: string | null): TvLayoutValue | null {
    if (!serverId) return null;
    try {
      const raw = this.storage?.getItem(tvLayoutCacheKey(serverId));
      if (!raw) return null;
      const edit = role === 'owner' ? this.readEdits(serverId) : null;
      return layoutOf(parsePrefs({ ...JSON.parse(raw), ...edit }));
    } catch {
      return null;
    }
  }

  private readLast(accountId: string | null): { id: string; isDefault: boolean } | null {
    if (!accountId) return null;
    try {
      const raw = this.storage?.getItem(tvLayoutLastKey(accountId));
      if (!raw) return null;
      const value: unknown = JSON.parse(raw);
      if (!value || typeof value !== 'object') return null;
      const stored = value as Record<string, unknown>;
      return typeof stored['id'] === 'string' && typeof stored['isDefault'] === 'boolean'
        ? { id: stored['id'], isDefault: stored['isDefault'] }
        : null;
    } catch {
      return null;
    }
  }

  private writeLast(accountId: string, id: string, isDefault: boolean): void {
    try {
      this.storage?.setItem(tvLayoutLastKey(accountId), JSON.stringify({ id, isDefault }));
    } catch {
      // Sem armazenamento, a TV selecionada continua conhecida nesta sessão.
    }
  }

  private writeBase(serverId: string, value: TvLayoutValue | null): void {
    try {
      const key = tvLayoutCacheKey(serverId);
      if (value === null) this.storage?.removeItem(key);
      else this.storage?.setItem(key, JSON.stringify(value));
    } catch {
      // A base recebida segue em memória enquanto o armazenamento estiver bloqueado.
    }
    this.storedVersion.update((version) => version + 1);
  }

  /**
   * As mudanças do dono ainda sem confirmação, só os campos mudados. Uma gravação pendente de antes (o documento todo)
   * é lida como mudança de todos os campos, que é o que ela já era.
   */
  private readEdits(serverId: string): Partial<TvLayoutValue> | null {
    const inMemory = this.edits.get(serverId);
    if (inMemory) return inMemory;
    try {
      const raw = this.storage?.getItem(tvLayoutPendingKey(serverId));
      const parsed: unknown = raw ? JSON.parse(raw) : null;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      const fields = LAYOUT_KEYS.filter((key) => Object.hasOwn(parsed, key));
      return fields.length > 0 ? pickLayout(layoutOf(parsePrefs(parsed)), fields) : null;
    } catch {
      return null;
    }
  }

  private writeEdits(serverId: string, edit: Partial<TvLayoutValue>): void {
    this.edits.set(serverId, edit);
    try {
      this.storage?.setItem(tvLayoutPendingKey(serverId), JSON.stringify(edit));
    } catch {
      // Sem armazenamento, a mudança ainda é enviada nesta sessão.
    }
    this.storedVersion.update((version) => version + 1);
  }

  /** Esquece as mudanças enviadas, se nada mudou depois do envio (o que mudou segue na fila). */
  private clearEdits(serverId: string, sent: Partial<TvLayoutValue>): void {
    if (JSON.stringify(this.readEdits(serverId)) !== JSON.stringify(sent)) return;
    this.edits.delete(serverId);
    try {
      this.storage?.removeItem(tvLayoutPendingKey(serverId));
    } catch {
      // A resposta do servidor já confirmou a mudança.
    }
  }

  private isCurrent(accountId: string, serverId: string, role: string | null): boolean {
    const now = this.owner();
    return now.accountId === accountId && now.serverId === serverId && now.role === role;
  }

  private async load(accountId: string, serverId: string): Promise<void> {
    const revision = this.revisions.get(serverId) ?? 0;
    const read = (this.reads.get(serverId) ?? 0) + 1;
    this.reads.set(serverId, read);
    const role = this.owner().role;
    try {
      let layout = await this.api.layout(serverId);
      if (!this.isCurrent(accountId, serverId, role)) return;
      if ((this.revisions.get(serverId) ?? 0) !== revision) return;
      // Uma leitura mais nova desta TV já começou; esta resposta é antiga.
      if (this.reads.get(serverId) !== read) return;
      if (!layout && role === 'owner') {
        // A primeira carga leva as escolhas antigas do dono; POST não substitui uma base criada em outro aparelho.
        const legacy = parsePrefs(this.personal());
        try {
          layout = await this.api.seedLayout(serverId, layoutOf(legacy));
        } catch {
          layout = await this.api.layout(serverId);
        }
      }
      // Uma gravação desta sessão terminou durante a leitura: ela é a mais nova e já está em `confirmed`.
      if (!this.isCurrent(accountId, serverId, role)) return;
      if ((this.revisions.get(serverId) ?? 0) !== revision || this.reads.get(serverId) !== read)
        return;
      if (!layout && role !== 'guest') return;
      const parsed = layout ? layoutOf(parsePrefs(layout)) : null;
      const owner = role === 'owner';
      if (owner && parsed) this.confirmed.set(serverId, parsed);
      // O que o dono mudou enquanto a leitura não voltava fica por cima e vai ao servidor agora.
      const edit = owner ? this.readEdits(serverId) : null;
      const shown = parsed && edit ? layoutOf(parsePrefs({ ...parsed, ...edit })) : parsed;
      this.base.set(shown);
      this.writeBase(serverId, shown);
      // Um apelido ainda sendo digitado espera o fim da digitação, como em `set`.
      if (owner && edit) {
        const nameOnly = Object.keys(edit).every((key) => key === 'name');
        this.schedule(serverId, nameOnly ? TV_LAYOUT_TEXT_SAVE_DELAY_MS : 0);
      }
    } catch {
      // Sem rede, a última base desta TV continua disponível no aparelho.
    }
  }
}

const LAYOUT_KEYS = Object.keys(layoutOf(TV_PREFS_DEFAULTS)) as (keyof TvLayoutValue)[];

function pickLayout(
  value: TvLayoutValue,
  fields: readonly (keyof TvLayoutValue)[],
): Partial<TvLayoutValue> {
  return Object.fromEntries(fields.map((key) => [key, value[key]])) as Partial<TvLayoutValue>;
}

/**
 * As escolhas VISÍVEIS na folha "Personalizar" estão todas no padrão. O apelido fica de fora: ele não se escolhe mais
 * na folha, e um apelido salvo não pode ligar o "Restaurar padrão" para apagá-lo num toque sem campo para reverter.
 */
function sameAsDefaults(value: TvPrefsValue): boolean {
  const defaults = TV_VISUAL_DEFAULTS;
  return (
    value.buttonSize === defaults.buttonSize &&
    value.showMedia === defaults.showMedia &&
    value.showChannel === defaults.showChannel &&
    value.vibration === defaults.vibration &&
    value.keepAwake === defaults.keepAwake &&
    value.showNumbers === defaults.showNumbers &&
    value.showTouchpad === defaults.showTouchpad &&
    value.showAppNames === defaults.showAppNames &&
    value.wholeLogo === defaults.wholeLogo &&
    value.startPage === defaults.startPage &&
    value.padSpeed === defaults.padSpeed &&
    value.pillLayout === defaults.pillLayout &&
    value.extraKeys === null &&
    value.dismissedSuggestions.length === 0
  );
}

/** As escolhas pessoais presentes em `value` (as ausentes seguem ausentes, e a disposição comum as completa). */
function personalOnly(value: Partial<TvPrefsValue>): Partial<TvPrefsValue> {
  return Object.fromEntries(
    TV_PERSONAL_KEYS.filter((key) => value[key] !== undefined).map((key) => [key, value[key]]),
  ) as Partial<TvPrefsValue>;
}
