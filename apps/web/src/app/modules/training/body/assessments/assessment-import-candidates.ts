import type { PhysicalAssessmentMeasure } from '../../data/physical-assessments/physical-assessment';
import { KIND_LABELS } from './assessment-format';
import type { ImportAssessment } from './assessment-import-file';

export interface ImportCandidate {
  readonly key: string;
  readonly label: string;
  value: string;
  selected: boolean;
  measure?: MeasureDraft;
}

export interface MeasureDraft {
  type: string;
  reportedValue: string;
  unit: string;
  kind: PhysicalAssessmentMeasure['kind'];
  side: 'left' | 'right' | '';
  method: string;
  source: string;
}

/** Lists the filled fields of the file for review; only the date starts selected. */
export function buildImportCandidates(row: ImportAssessment): ImportCandidate[] {
  const candidates: ImportCandidate[] = [];
  const add = (key: string, label: string, value: unknown, selected = false) => {
    if (value === null || value === undefined || value === '') return;
    candidates.push({ key, label, value: String(value), selected });
  };
  add(
    'assessedOn',
    $localize`:@@training.assessments.date:Data da avaliação`,
    row.assessedOn,
    true,
  );
  add('origin', $localize`:@@training.assessments.origin:Origem / clínica / sistema`, row.origin);
  add(
    'professional',
    $localize`:@@training.assessments.professional:Profissional informado`,
    row.professional,
  );
  add(
    'reportedAgeYears',
    $localize`:@@training.assessments.reported-age:Idade na data`,
    row.reportedAgeYears,
  );
  add('statedGoal', $localize`:@@training.assessments.goal:Objetivo informado`, row.statedGoal);
  add(
    'activityStatus',
    $localize`:@@training.assessments.activity:Atividade informada`,
    row.activityStatus,
  );
  add(
    'plannedFrequencyPerWeek',
    $localize`:@@training.assessments.frequency:Frequência planejada`,
    row.plannedFrequencyPerWeek,
  );
  add('notes', $localize`:@@training.assessments.notes-title:Observações`, row.notes);
  for (const [index, measure] of (row.measurements ?? []).entries()) {
    const provenance = [measure.source, measure.method, KIND_LABELS[measure.kind]]
      .filter(Boolean)
      .join(' · ');
    candidates.push({
      key: `measurement-${index}`,
      label: $localize`:@@training.assessments.measure-field:Resultado ${index + 1}:index:`,
      value:
        `${measure.reportedValue} ${measure.unit}${provenance ? ` · ${provenance}` : ''}`.trim(),
      selected: false,
      measure: {
        type: measure.type,
        reportedValue: String(measure.reportedValue),
        unit: measure.unit,
        kind: measure.kind,
        side: measure.side ?? '',
        method: measure.method ?? '',
        source: measure.source ?? '',
      },
    });
  }
  return candidates;
}

/** Whether a chosen measure lacks its type or value, or a chosen number cannot be read. */
export function hasInvalidCandidate(chosen: readonly ImportCandidate[]): boolean {
  const invalidMeasure = chosen.some(
    (candidate) =>
      candidate.measure &&
      (!candidate.measure.type.trim() || !candidate.measure.reportedValue.trim()),
  );
  const invalidNumber = chosen.some(
    (candidate) =>
      (candidate.key === 'reportedAgeYears' || candidate.key === 'plannedFrequencyPerWeek') &&
      candidate.value.trim() !== '' &&
      parseOptionalNumber(candidate.value.trim()) === null,
  );
  return invalidMeasure || invalidNumber;
}

/** Turns the selected measure drafts into the measurements to save. */
export function selectedMeasurements(
  candidates: readonly ImportCandidate[],
): PhysicalAssessmentMeasure[] {
  return candidates.flatMap((candidate) => {
    const measure = candidate.selected ? candidate.measure : undefined;
    if (!measure || !measure.type.trim() || !measure.reportedValue.trim()) return [];
    return [
      {
        type: measure.type.trim(),
        reportedValue: measure.reportedValue,
        unit: measure.unit.trim(),
        kind: measure.kind,
        side: measure.side || null,
        method: measure.method.trim() || null,
        source: measure.source.trim() || null,
      },
    ];
  });
}

export function parseOptionalNumber(value: string | undefined): number | null {
  return value !== undefined && /^\d+(\.\d+)?$/.test(value) ? Number(value) : null;
}

export function isDateKey(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}
