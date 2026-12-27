import { isExtraKey, MAIN_EXTRAS_MAX } from './tv-extras';
import { TvKey } from './tv-types';
import {
  TV_BUTTON_SIZES,
  TV_PAD_SPEEDS,
  TV_PILL_LAYOUTS,
  TV_START_PAGES,
  type TvButtonSize,
  type TvPadSpeed,
  type TvPillLayout,
  type TvStartPage,
} from './tv-prefs-types';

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

export function layoutOf(value: TvPrefsValue): TvLayoutValue {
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
export const TV_VISUAL_DEFAULTS: Omit<TvPrefsValue, 'name'> = {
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
export function parsePrefs(raw: unknown): TvPrefsValue {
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

export const LAYOUT_KEYS = Object.keys(layoutOf(TV_PREFS_DEFAULTS)) as (keyof TvLayoutValue)[];

export function pickLayout(
  value: TvLayoutValue,
  fields: readonly (keyof TvLayoutValue)[],
): Partial<TvLayoutValue> {
  return Object.fromEntries(fields.map((key) => [key, value[key]])) as Partial<TvLayoutValue>;
}

/**
 * As escolhas VISÍVEIS na folha "Personalizar" estão todas no padrão. O apelido fica de fora: ele não se escolhe mais
 * na folha, e um apelido salvo não pode ligar o "Restaurar padrão" para apagá-lo num toque sem campo para reverter.
 */
export function sameAsDefaults(value: TvPrefsValue): boolean {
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
export function personalOnly(value: Partial<TvPrefsValue>): Partial<TvPrefsValue> {
  return Object.fromEntries(
    TV_PERSONAL_KEYS.filter((key) => value[key] !== undefined).map((key) => [key, value[key]]),
  ) as Partial<TvPrefsValue>;
}
