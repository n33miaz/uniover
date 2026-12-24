import {
  ASSESSMENT_DOCUMENT_MAX_BYTES,
  ASSESSMENT_DOCUMENTS_MAX_BYTES,
} from '../../data/physical-assessments/physical-assessment-repository';
import {
  prepareAssessmentDocuments,
  validateAssessmentExport,
  type ImportedDocument,
} from './assessment-import-file';

const JPEG = '/9j/';
const MEASURE = { type: 'waist', reportedValue: '81', unit: 'cm', kind: 'measured' };

function exported(assessment: Record<string, unknown> = {}): unknown {
  return {
    exportType: 'physical-assessment',
    assessment: { assessedOn: '2026-03-04', ...assessment },
  };
}

function jpeg(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { name: 'relatorio.jpg', mediaType: 'image/jpeg', dataBase64: JPEG, ...overrides };
}

/** Base64 of `bytes` zero bytes; `bytes` is a multiple of 3, so there is no padding. */
function zeros(bytes: number): string {
  return 'AAAA'.repeat(bytes / 3);
}

function chosen(dataBase64: string, name = 'relatorio.jpg'): ImportedDocument {
  return { name, mediaType: 'image/jpeg', dataBase64, selected: true };
}

describe('validateAssessmentExport', () => {
  it('reads every field of an exported assessment', () => {
    const fields = {
      origin: 'Clínica sintética',
      professional: 'Profissional sintético',
      reportedAgeYears: 30,
      statedGoal: 'Objetivo sintético',
      activityStatus: 'Ativo',
      plannedFrequencyPerWeek: 3,
      notes: 'Observação sintética',
      measurements: [MEASURE],
    };

    expect(validateAssessmentExport(exported({ ...fields, documents: [jpeg()] }))).toEqual({
      assessedOn: '2026-03-04',
      ...fields,
      documents: [
        { name: 'relatorio.jpg', mediaType: 'image/jpeg', dataBase64: JPEG, selected: false },
      ],
      skippedDocuments: false,
    });
  });

  it('fills what is missing, empty or of another type with null and empty lists', () => {
    const row = validateAssessmentExport(
      exported({ origin: '', professional: 7, reportedAgeYears: '30', notes: null }),
    );

    expect(row).toEqual({
      assessedOn: '2026-03-04',
      origin: null,
      professional: null,
      reportedAgeYears: null,
      statedGoal: null,
      activityStatus: null,
      plannedFrequencyPerWeek: null,
      notes: null,
      measurements: [],
      documents: [],
      skippedDocuments: false,
    });
  });

  it.each([
    ['null', null],
    ['a list', []],
    ['another export type', { exportType: 'workout', assessment: { assessedOn: '2026-03-04' } }],
    ['no assessment', { exportType: 'physical-assessment' }],
    ['an assessment that is a list', { exportType: 'physical-assessment', assessment: [] }],
  ])('refuses a file with %s', (_, value) => {
    expect(() => validateAssessmentExport(value)).toThrow('Formato não reconhecido');
  });

  it.each([undefined, 20260304, '04/03/2026', '2026-03-04T00:00:00Z'])(
    'refuses the date %s',
    (assessedOn) => {
      expect(() => validateAssessmentExport(exported({ assessedOn }))).toThrow(
        'Data não reconhecida',
      );
    },
  );

  it.each([
    { reportedValue: 81 },
    { side: null, method: null, source: null },
    { side: 'left', method: 'Fita', source: 'Relatório' },
    { side: 'right', kind: 'calculated' },
    { kind: 'reference' },
  ])('accepts a measure with %o', (overrides) => {
    const measure = { ...MEASURE, ...overrides };

    expect(validateAssessmentExport(exported({ measurements: [measure] })).measurements).toEqual([
      measure,
    ]);
  });

  it.each([
    { type: 1 },
    { reportedValue: null },
    { unit: undefined },
    { kind: 'guessed' },
    { side: 'both' },
    { method: 1 },
    { source: 1 },
  ])('refuses the whole file when a measure has %o', (overrides) => {
    const measurements = [MEASURE, { ...MEASURE, ...overrides }];

    expect(() => validateAssessmentExport(exported({ measurements }))).toThrow('Medição inválida');
  });

  it('refuses measures and attachments that are not lists', () => {
    expect(() => validateAssessmentExport(exported({ measurements: {} }))).toThrow(
      'Medição inválida',
    );
    expect(() => validateAssessmentExport(exported({ documents: {} }))).toThrow('Anexos inválidos');
  });

  it.each([
    ['no name', { name: '' }],
    ['a name above 255 characters', { name: 'a'.repeat(256) }],
    ['no media type', { mediaType: undefined }],
    ['no data', { dataBase64: '' }],
    ['a length that is not base64', { dataBase64: '/9j' }],
    ['a character outside base64', { dataBase64: '/9j/AA-A' }],
    ['the format of another image type', { mediaType: 'image/png' }],
    ['a type that is not an image', { mediaType: 'application/pdf' }],
    ['more bytes than the limit', { dataBase64: JPEG + zeros(ASSESSMENT_DOCUMENT_MAX_BYTES) }],
  ])('leaves out an attachment with %s and keeps the others', (_, overrides) => {
    const row = validateAssessmentExport(exported({ documents: [jpeg(overrides), jpeg()] }));

    expect(row.documents?.map((document) => document.dataBase64)).toEqual([JPEG]);
    expect(row.skippedDocuments).toBe(true);
  });
});

describe('prepareAssessmentDocuments', () => {
  it('decodes each image with its name and type', async () => {
    const prepared = prepareAssessmentDocuments([
      chosen('/9j/AQ==', 'frente.jpg'),
      chosen('/9j/AQI=', 'costas.jpg'),
    ]);

    expect(prepared.map(({ name, mediaType }) => [name, mediaType])).toEqual([
      ['frente.jpg', 'image/jpeg'],
      ['costas.jpg', 'image/jpeg'],
    ]);
    expect(prepared.map(({ blob }) => blob.type)).toEqual(['image/jpeg', 'image/jpeg']);
    const bytes = await Promise.all(
      prepared.map(async ({ blob }) => [...new Uint8Array(await blob.arrayBuffer())]),
    );
    expect(bytes).toEqual([
      [0xff, 0xd8, 0xff, 1],
      [0xff, 0xd8, 0xff, 1, 2],
    ]);
  });

  it('returns nothing when no image was chosen', () => {
    expect(prepareAssessmentDocuments([])).toEqual([]);
  });

  it('refuses data that is not base64', () => {
    expect(() => prepareAssessmentDocuments([chosen('not-base64')])).toThrow('Base64 inválido');
  });

  it('accepts an image at the size limit and refuses one above it', () => {
    const [document] = prepareAssessmentDocuments([chosen(zeros(ASSESSMENT_DOCUMENT_MAX_BYTES))]);

    expect(document.blob.size).toBe(ASSESSMENT_DOCUMENT_MAX_BYTES);
    expect(() =>
      prepareAssessmentDocuments([chosen(zeros(ASSESSMENT_DOCUMENT_MAX_BYTES + 3))]),
    ).toThrow();
  });

  it('accepts images up to the total limit and refuses the one that goes above it', () => {
    const largest = chosen(zeros(ASSESSMENT_DOCUMENT_MAX_BYTES));
    const rest = chosen(zeros(ASSESSMENT_DOCUMENTS_MAX_BYTES - 2 * ASSESSMENT_DOCUMENT_MAX_BYTES));

    expect(prepareAssessmentDocuments([largest, largest, rest])).toHaveLength(3);
    expect(() => prepareAssessmentDocuments([largest, largest, rest, chosen(JPEG)])).toThrow(
      'Total de imagens acima do limite',
    );
  });
});
