import type { SettingsGroup } from './settings-entries';

/** Um lugar que a busca abre: uma tela, ou uma opção dentro dela. */
export interface SettingsPlace {
  readonly title: string;
  /** Onde fica: o nome da tela (para uma opção) ou o que há dentro (para uma tela). */
  readonly where: string;
  readonly words: string;
  readonly link: string;
  readonly fragment?: string;
  readonly admin: boolean;
}

/** Palavras que a pessoa digita e que não dizem nada sobre o que ela procura. */
const FILLERS = new Set(
  $localize`:@@settings.search.fillers:a o as os um uma de do da dos das em no na e que meu minha para`.split(
    ' ',
  ),
);

/** Todos os lugares dos grupos da conta. A busca só conhece o que recebe: o que a conta não abre não está aqui. */
export function settingsPlaces(groups: readonly SettingsGroup[]): readonly SettingsPlace[] {
  return groups.flatMap((group) => [
    ...group.options.map((option) => ({ ...option, where: group.title })),
    ...group.entries.flatMap(({ title, about, words, link, admin, options }) => [
      { title, where: about, words, link, admin },
      ...options.map((option) => ({ ...option, where: title })),
    ]),
  ]);
}

/** Os lugares com todas as palavras digitadas (o começo de cada uma basta). Primeiro os que as têm no nome. */
export function searchSettings(
  places: readonly SettingsPlace[],
  typed: string,
): readonly SettingsPlace[] {
  const all = wordsOf(typed);
  const meaningful = all.filter((word) => !FILLERS.has(word));
  const wanted = meaningful.length > 0 ? meaningful : all;
  if (wanted.length === 0) return [];
  const has = (text: string) => {
    const words = wordsOf(text);
    return wanted.every((start) => words.some((word) => word.startsWith(start)));
  };
  const named = places.filter((place) => has(place.title));
  const described = places.filter(
    (place) => !named.includes(place) && has(`${place.title} ${place.where} ${place.words}`),
  );
  return [...named, ...described];
}

/** Sem acento, sem maiúscula e sem pontuação: "Segurança" e "seguranca" são a mesma palavra. */
function wordsOf(text: string): string[] {
  return (
    text
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}
