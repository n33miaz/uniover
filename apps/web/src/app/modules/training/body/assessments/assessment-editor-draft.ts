import type {
  LocalPhysicalAssessment,
  PhysicalAssessmentMeasure,
} from '../../data/physical-assessments/physical-assessment';
import type { PhysicalAssessmentDraft } from '../../data/physical-assessments/physical-assessment-repository';
import { measureType } from './assessment-format';

/** The editor fields as the inputs hold them: text, empty when not informed. */
export interface AssessmentFormDraft {
  assessedOn: string;
  origin: string;
  professional: string;
  reportedAgeYears: string;
  statedGoal: string;
  activityStatus: string;
  plannedFrequencyPerWeek: string;
  notes: string;
}

function todayKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export function emptyFormDraft(): AssessmentFormDraft {
  return {
    assessedOn: todayKey(),
    origin: '',
    professional: '',
    reportedAgeYears: '',
    statedGoal: '',
    activityStatus: '',
    plannedFrequencyPerWeek: '',
    notes: '',
  };
}

export function formDraftFrom(record: LocalPhysicalAssessment): AssessmentFormDraft {
  return {
    assessedOn: record.assessedOn,
    origin: record.origin ?? '',
    professional: record.professional ?? '',
    reportedAgeYears: record.reportedAgeYears == null ? '' : String(record.reportedAgeYears),
    statedGoal: record.statedGoal ?? '',
    activityStatus: record.activityStatus ?? '',
    plannedFrequencyPerWeek:
      record.plannedFrequencyPerWeek == null ? '' : String(record.plannedFrequencyPerWeek),
    notes: record.notes ?? '',
  };
}

/** What gets saved: trimmed text, blanks as null, and only the measures that have a name and a value. */
export function assessmentFrom(
  draft: AssessmentFormDraft,
  measures: readonly PhysicalAssessmentMeasure[],
): PhysicalAssessmentDraft {
  return {
    assessedOn: draft.assessedOn,
    origin: draft.origin.trim() || null,
    professional: draft.professional.trim() || null,
    reportedAgeYears: draft.reportedAgeYears ? Number(draft.reportedAgeYears) : null,
    statedGoal: draft.statedGoal.trim() || null,
    activityStatus: draft.activityStatus.trim() || null,
    plannedFrequencyPerWeek: draft.plannedFrequencyPerWeek
      ? Number(draft.plannedFrequencyPerWeek)
      : null,
    notes: draft.notes.trim() || null,
    measurements: measures
      .filter((row) => row.type.trim() && String(row.reportedValue).trim())
      .map((row) => ({ ...row, type: measureType(row.type), unit: row.unit.trim() })),
  };
}
