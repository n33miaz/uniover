import { NearbyTv, TvItem } from './system-api';

/** Tamanho máximo do nome da TV, o mesmo da API. */
export const NAME_MAX = 60;
export const LEGACY_DEFAULT_TV_NAME = 'TV';

export function editableNickname(tv: TvItem | null): string {
  if (!tv) return '';
  if (tv.nickname !== undefined) return tv.nickname ?? '';
  return tv.name === LEGACY_DEFAULT_TV_NAME ? '' : tv.name;
}
/** Anunciada pelo agente que fecha os outros apps no Modo Foco; sem ela o campo nem é enviado. */
export const FOCUS_CLOSES_CAPABILITY = 'tv.focus-closes-background.v1';
/** Anunciada pelo agente que aceita o catálogo de apps do Modo Foco; sem ela a lista nem aparece. */
export const FOCUS_CATALOG_CAPABILITY = 'tv.focus-catalog.v1';

/** Um app da lista do catálogo do Modo Foco: ligado, ele liga o Modo Foco sozinho quando está tocando. */
export interface CatalogRow {
  readonly package: string;
  readonly label: string;
  readonly on: boolean;
}
/** Anunciada pelo agente que faz a manutenção automática por conta própria (a Samsung, sem ADB). */
export const MAINTENANCE_CAPABILITY = 'tv.maintenance.v1';

/** Uma TV que um computador achou na rede dele, com o computador que a achou. */
export interface NearbyRow {
  readonly key: string;
  readonly slug: string;
  readonly computerName: string;
  readonly tv: NearbyTv;
}

/** The names a join can keep, the one of this TV first; empty when there is nothing to choose. */
export function namesToKeep(tv: TvItem | null, twin: TvItem | null): readonly TvItem[] {
  return tv && twin && tv.name !== twin.name ? [tv, twin] : [];
}

/** Which name starts selected: the one of the computer when a person typed it, else the one of the phone. */
export function typedName(names: readonly TvItem[]): string | null {
  const [own, twin] = names;
  if (!own || !twin) return null;
  return twin.nickname === null ? own.id : twin.id;
}

export function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item) => b.includes(item));
}
