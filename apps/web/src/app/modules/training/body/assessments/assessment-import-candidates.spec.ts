import {
  buildImportCandidates,
  hasInvalidCandidate,
  parseOptionalNumber,
  readDate,
  selectedMeasurements,
  writtenDate,
  type ImportCandidate,
  type MeasureDraft,
} from './assessment-import-candidates';

function measureCandidate(
  measure: Partial<MeasureDraft> = {},
  overrides: Partial<ImportCandidate> = {},
): ImportCandidate {
  return {
    key: 'measurement-0',
    label: 'Resultado 1',
    value: '81 cm',
    selected: true,
    measure: {
      type: 'waist',
      reportedValue: '81',
      unit: 'cm',
      kind: 'measured',
      side: '',
      method: '',
      source: '',
      ...measure,
    },
    ...overrides,
  };
}

function field(key: string, value: string): ImportCandidate {
  return { key, label: key, value, selected: true };
}

describe('buildImportCandidates', () => {
  it('lists only the filled fields, in order, with just the date selected', () => {
    const candidates = buildImportCandidates({
      assessedOn: '2026-03-04',
      origin: 'Clínica sintética',
      professional: null,
      reportedAgeYears: 0,
      statedGoal: '',
      notes: 'Observação sintética',
    });

    expect(candidates.map(({ key, value, selected }) => [key, value, selected])).toEqual([
      ['assessedOn', '2026-03-04', true],
      ['origin', 'Clínica sintética', false],
      ['reportedAgeYears', '0', false],
      ['notes', 'Observação sintética', false],
    ]);
  });

  it('describes each measure with its provenance and an editable draft', () => {
    const [candidate] = buildImportCandidates({
      measurements: [
        {
          type: 'calf',
          reportedValue: 39,
          unit: 'cm',
          kind: 'measured',
          side: 'right',
          method: 'fita',
        },
      ],
    });

    expect(candidate).toEqual({
      key: 'measurement-0',
      label: 'Resultado 1',
      value: '39 cm · fita · Medido',
      selected: false,
      measure: {
        type: 'calf',
        reportedValue: '39',
        unit: 'cm',
        kind: 'measured',
        side: 'right',
        method: 'fita',
        source: '',
      },
    });
  });
});

describe('hasInvalidCandidate', () => {
  it('accepts filled measures, readable numbers and emptied numbers', () => {
    expect(
      hasInvalidCandidate([
        measureCandidate(),
        field('reportedAgeYears', ' 42 '),
        field('plannedFrequencyPerWeek', ' '),
        field('notes', 'texto livre'),
      ]),
    ).toBe(false);
  });

  it.each([
    ['a measure without type', measureCandidate({ type: ' ' })],
    ['a measure without value', measureCandidate({ reportedValue: '' })],
    ['an unreadable age', field('reportedAgeYears', 'quarenta')],
    ['a negative frequency', field('plannedFrequencyPerWeek', '-3')],
  ])('refuses %s', (_case, candidate) => {
    expect(hasInvalidCandidate([candidate])).toBe(true);
  });
});

describe('selectedMeasurements', () => {
  it('trims the selected drafts and stores blanks as null', () => {
    expect(
      selectedMeasurements([
        field('notes', 'texto livre'),
        measureCandidate({}, { selected: false }),
        measureCandidate({ type: ' ' }),
        measureCandidate({ type: ' waist ', unit: ' cm ', side: 'left', method: ' fita ' }),
        measureCandidate({ source: ' ' }),
      ]),
    ).toEqual([
      {
        type: 'waist',
        reportedValue: '81',
        unit: 'cm',
        kind: 'measured',
        side: 'left',
        method: 'fita',
        source: null,
      },
      {
        type: 'waist',
        reportedValue: '81',
        unit: 'cm',
        kind: 'measured',
        side: null,
        method: null,
        source: null,
      },
    ]);
  });
});

describe('parseOptionalNumber', () => {
  it('reads plain decimals and refuses everything else', () => {
    expect(parseOptionalNumber('3')).toBe(3);
    expect(parseOptionalNumber('2.5')).toBe(2.5);
    for (const value of [undefined, '', '2,5', '-1', '1e3', ' 3']) {
      expect(parseOptionalNumber(value)).toBeNull();
    }
  });
});

describe('the date of the assessment', () => {
  it('is shown as people write it, and what is not a day stays as it came', () => {
    expect(writtenDate('2026-04-05')).toBe('05/04/2026');
    expect(writtenDate('2026-02-30')).toBe('2026-02-30');
  });

  it('is read as people write it or as the file brings it, only when the day exists', () => {
    expect(readDate('05/04/2026')).toBe('2026-04-05');
    expect(readDate(' 5/4/2026 ')).toBe('2026-04-05');
    expect(readDate('2024-02-29')).toBe('2024-02-29');
    for (const value of ['29/02/2026', '2026-02-29', '01/13/2026', '5/4/26', '04/2026', '']) {
      expect(readDate(value)).toBeNull();
    }
  });
});
