import type { LocalSet } from '../data/sessions/session';
import type { LiveRecords } from '../domain/progress/records';
import { formatKg } from '../shell/format';
import type { LiveEntry, LiveFocus } from './live-plan';
import { setText } from './today-text';

/**
 * Os textos que a tela do treino ao vivo deriva do que sabe do plano e das séries feitas: o título da série, as marcas
 * fora do normal, a posição na rotina, a lista das séries concluídas e as linhas do aviso de recorde. Cada função recebe
 * só o que usa; a tela só liga o resultado ao estado (mesma frase em todo o treino).
 */

/** Uma série já feita, pronta para a lista (texto, esforço, marca de recorde). */
export interface DoneRow {
  readonly set: LocalSet;
  readonly number: number;
  readonly text: string;
  readonly detail: string;
  readonly record: boolean;
}

const round1 = (value: number) => Math.round(value * 10) / 10;

/** "Série 2 de 3", "Série extra" ou "Série 3" (exercício fora da rotina, sem meta). */
export function setTitleText(focus: LiveFocus | null): string {
  if (focus === null) return '';
  const set = focus.setNumber;
  if (focus.extra && focus.targetSets !== null) {
    return $localize`:@@training.live.set-extra:Série extra`;
  }
  if (focus.targetSets === null) return $localize`:@@training.live.set-n:Série ${set}:set:`;
  const planned = focus.targetSets;
  return $localize`:@@training.live.set-of:Série ${set}:set: de ${planned}:planned:`;
}

/**
 * Só o que foge do normal aparece junto ao nome (trocado, supersérie, extra): músculo e equipamento estão no detalhe do
 * exercício, e a tela acesa tem o próprio interruptor no topo.
 */
export function focusTags(focus: LiveFocus | null, hasRoutine: boolean): string[] {
  if (focus === null) return [];
  const list: string[] = [];
  if (focus.swapped) list.push($localize`:@@training.live.swapped:trocado só hoje`);
  if (focus.supersetGroup !== null) list.push($localize`:@@training.live.superset:supersérie`);
  if (focus.position === null && hasRoutine) {
    list.push($localize`:@@training.live.extra:extra`);
  }
  return list;
}

/** "2 de 3 exercícios": a posição do exercício em foco na lista do treino; vazio quando ele não está nela. */
export function planPositionText(focus: LiveFocus | null, entries: readonly LiveEntry[]): string {
  if (focus === null) return '';
  const index = entries.findIndex((entry) => entry.key === focus.key);
  if (index < 0) return '';
  const total = entries.length;
  if (total === 1) return $localize`:@@training.live.position-one:1 exercício`;
  const place = index + 1;
  return $localize`:@@training.live.position:${place}:place: de ${total}:total: exercícios`;
}

/** As linhas da lista de séries feitas: só as de trabalho entram na numeração; o esforço e a nota viram o detalhe. */
export function doneSetRows(
  sets: readonly LocalSet[],
  recordIds: { has(id: string): boolean },
  recordType: string,
): DoneRow[] {
  let worked = 0;
  return sets.map((set) => {
    const isWork = set.setType !== 'warmup';
    if (isWork) worked++;
    const parts: string[] = [];
    if (!isWork) parts.push($localize`:@@training.live.warmup-tag:aquecimento`);
    if (set.rpe !== null) {
      const rpe = set.rpe;
      parts.push($localize`:@@training.live.rpe-tag:esforço ${rpe}:rpe:`);
    }
    if (set.note !== '') parts.push(set.note);
    return {
      set,
      number: isWork ? worked : 0,
      text: setText(set, recordType),
      detail: parts.join(' · '),
      record: recordIds.has(set.id),
    };
  });
}

/** As linhas do aviso de recorde (carga máxima e 1RM estimado, este arredondado); vazio quando o aviso não traz marca. */
export function recordBannerLines(banner: LiveRecords | null): string[] {
  if (banner === null) return [];
  const lines: string[] = [];
  if (banner.maxWeight !== null) {
    const now = formatKg(banner.maxWeight.weightKg);
    const before = formatKg(banner.maxWeight.previousKg);
    lines.push(
      $localize`:@@training.live.record-max:carga máxima ${now}:now: (antes ${before}:before:)`,
    );
  }
  if (banner.oneRepMax !== null) {
    const now = formatKg(round1(banner.oneRepMax.valueKg));
    const before = formatKg(round1(banner.oneRepMax.previousKg));
    lines.push(
      $localize`:@@training.live.record-1rm:1RM estimado ${now}:now: (antes ${before}:before:)`,
    );
  }
  return lines;
}
