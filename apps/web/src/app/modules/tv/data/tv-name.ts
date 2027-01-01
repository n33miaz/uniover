import { controllableTv } from './tv-hidden';
import { oneOfEach } from './tv-same';
import { TvSummary } from './tv-types';

/** Separa a marca do que a distingue quando duas TVs disponíveis têm a mesma marca e nenhum apelido. */
export const TV_NAME_SEPARATOR = ' · ';

/**
 * O nome curto de uma TV, o que aparece em negrito no topo e na lista de TVs: o apelido, se houver; senão a marca. Só
 * quando outra TV disponível (sem apelido) tem a mesma marca entra um complemento curto: o modelo, ou o nome padrão
 * (`TCL 2`) quando nem o modelo as separa. Uma API anterior aos nomes padrão (sem `standardName`) mantém o nome livre.
 */
export function tvShortName(tv: TvSummary, list: readonly TvSummary[]): string {
  // The two records of the same TV are one, and do not tell each other apart.
  const choices = oneOfEach(list, (_, pc) => pc.id !== tv.id);
  if (tv.nickname?.trim()) return tv.nickname.trim();
  const base = baseName(tv, choices);
  const key = base.toLowerCase();
  const same = choices
    .filter((other) => other.id !== tv.id && controllableTv(other) && !other.nickname?.trim())
    .filter((other) => baseName(other, choices).toLowerCase() === key);
  if (same.length === 0) return base;
  const group = [tv, ...same].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const taken = new Set(
    choices
      .filter((other) => other.id !== tv.id)
      .map((other) => baseName(other, choices).toLowerCase()),
  );
  const position = group.findIndex((other) => other.id === tv.id);
  if (position === 0) return base;
  let name = base;
  let count = 1;
  for (let seen = 0; seen < position;) {
    count += 1;
    name = `${base} ${count}`;
    if (!taken.has(name.toLowerCase())) seen += 1;
  }
  return name;
}

function baseName(tv: TvSummary, choices: readonly TvSummary[]): string {
  const nickname = tv.nickname?.trim();
  if (nickname) return nickname;
  const brand = tv.brand?.trim();
  if (tv.standardName === undefined || !brand) return tv.name.trim();
  const brandKey = brand.toLowerCase();
  const twins = choices.filter(
    (other) =>
      other.id !== tv.id &&
      controllableTv(other) &&
      !other.nickname?.trim() &&
      other.brand?.trim().toLowerCase() === brandKey,
  );
  if (twins.length === 0) return brand;
  const model = tv.model?.trim();
  const modelKey = model?.toLowerCase();
  if (model && twins.every((other) => other.model?.trim().toLowerCase() !== modelKey)) {
    return `${brand}${TV_NAME_SEPARATOR}${model}`;
  }
  return tv.standardName;
}

/**
 * O nome do topo do controle para a TV escolhida (vazio quando não há o que mostrar e vale o nome de fábrica). Com a
 * API anterior aos nomes padrão, o nome livre só aparece quando há mais de uma TV, como sempre foi.
 */
export function tvTitle(tv: TvSummary | null, choices: readonly TvSummary[]): string {
  if (!tv) return '';
  if (tv.standardName === undefined) return choices.length > 1 ? tv.name.trim() : '';
  return tvShortName(tv, choices);
}

/** Marca e modelo numa linha, para os detalhes da TV na lista (vazio quando a TV ainda não se identificou). */
export function tvHardware(tv: TvSummary): string {
  return [tv.brand, tv.model]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(' ');
}
