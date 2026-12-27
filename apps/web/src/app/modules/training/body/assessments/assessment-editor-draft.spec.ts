import type { LocalPhysicalAssessment } from '../../data/physical-assessments/physical-assessment';
import { assessmentFrom, emptyFormDraft, formDraftFrom } from './assessment-editor-draft';

describe('assessment editor draft', () => {
  afterEach(() => vi.useRealTimers());

  it('starts empty, dated on the local day', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 0, 5, 23, 30));

    const { assessedOn, ...rest } = emptyFormDraft();

    expect(assessedOn).toBe('2026-01-05');
    expect(Object.values(rest).every((value) => value === '')).toBe(true);
  });

  it('shows missing fields as empty text and keeps a zero', () => {
    const record = {
      assessedOn: '2026-01-12',
      origin: null,
      reportedAgeYears: 0,
      plannedFrequencyPerWeek: null,
    } as LocalPhysicalAssessment;

    expect(formDraftFrom(record)).toEqual({
      ...emptyFormDraft(),
      assessedOn: '2026-01-12',
      reportedAgeYears: '0',
    });
  });

  it('saves trimmed text, blanks as null and only complete measures', () => {
    const draft = {
      ...emptyFormDraft(),
      assessedOn: '2026-01-12',
      origin: '  Clínica sintética ',
      professional: '   ',
      reportedAgeYears: '31',
    };

    expect(
      assessmentFrom(draft, [
        { type: ' Panturrilha ', reportedValue: '39', unit: ' cm ', kind: 'measured' },
        { type: 'Peso', reportedValue: ' ', unit: 'kg', kind: 'measured' },
        { type: '', reportedValue: '10', unit: '', kind: 'measured' },
      ]),
    ).toEqual({
      assessedOn: '2026-01-12',
      origin: 'Clínica sintética',
      professional: null,
      reportedAgeYears: 31,
      statedGoal: null,
      activityStatus: null,
      plannedFrequencyPerWeek: null,
      notes: null,
      measurements: [{ type: 'calf', reportedValue: '39', unit: 'cm', kind: 'measured' }],
    });
  });
});
