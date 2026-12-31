import { TestBed } from '@angular/core/testing';
import { setupTraining } from '../sync/training-test-kit';
import type { LocalAssessmentDocument, LocalPhysicalAssessment } from './physical-assessment';
import { PhysicalAssessmentExport } from './physical-assessment-export';

const CREATED_AT = Date.UTC(2026, 2, 4, 12, 0, 0);
const UPDATED_AT = Date.UTC(2026, 2, 5, 8, 30, 15, 250);
const EXPORTED_AT = Date.UTC(2026, 9, 8, 17, 45, 30, 500);

function record(overrides: Partial<LocalPhysicalAssessment> = {}): LocalPhysicalAssessment {
  return {
    id: 'assessment-1',
    assessedOn: '2026-03-04',
    createdAt: CREATED_AT,
    updatedAt: UPDATED_AT,
    ...overrides,
  };
}

function attachment(
  id: string,
  addedAt: number,
  content: Uint8Array<ArrayBuffer>,
): LocalAssessmentDocument {
  return {
    id,
    assessmentId: 'assessment-1',
    name: `${id}.jpg`,
    mediaType: 'image/jpeg',
    data: content.buffer,
    bytes: content.length,
    addedAt,
  };
}

function setup() {
  const t = setupTraining();
  t.pause();
  t.runtime.time = EXPORTED_AT;
  return { db: t.trainingDb, exporter: TestBed.inject(PhysicalAssessmentExport) };
}

describe('PhysicalAssessmentExport', () => {
  it('returns null for an unknown id, even when other records exist', async () => {
    const { db, exporter } = setup();
    await db.physicalAssessments.add(record());

    expect(await exporter.build('missing')).toBeNull();
  });

  it('fills every absent optional field and dates the payload with the runtime clock', async () => {
    const { db, exporter } = setup();
    await db.physicalAssessments.add(record());

    expect(await exporter.build('assessment-1')).toStrictEqual({
      app: 'uniover',
      module: 'training',
      exportType: 'physical-assessment',
      exportVersion: 1,
      exportedAt: '2026-10-08T17:45:30.500Z',
      assessment: {
        id: 'assessment-1',
        assessedOn: '2026-03-04',
        origin: null,
        professional: null,
        reportedAgeYears: null,
        statedGoal: null,
        activityStatus: null,
        plannedFrequencyPerWeek: null,
        notes: null,
        measurements: [],
        createdAt: '2026-03-04T12:00:00.000Z',
        updatedAt: '2026-03-05T08:30:15.250Z',
        documents: [],
      },
    });
  });

  it('keeps the recorded values, including zero and empty text', async () => {
    const { db, exporter } = setup();
    const fields = {
      origin: 'Synthetic report',
      professional: 'Test professional',
      reportedAgeYears: 0,
      statedGoal: 'Track measurements',
      activityStatus: 'Inactive',
      plannedFrequencyPerWeek: 0,
      notes: '',
      measurements: [
        { type: 'waist', reportedValue: '00', unit: 'cm', kind: 'reference', side: null },
      ],
    } satisfies Partial<LocalPhysicalAssessment>;
    await db.physicalAssessments.add(record(fields));

    expect(await exporter.build('assessment-1')).toMatchObject({ assessment: fields });
  });

  it('lists documents from the oldest to the newest, whatever their ids', async () => {
    const { db, exporter } = setup();
    await db.physicalAssessments.add(record());
    // Primary key order (a, b, c) differs from the order in which they were added (b, c, a).
    await db.assessmentDocuments.bulkAdd([
      attachment('a', CREATED_AT + 3000, new Uint8Array([0xff, 0xd8, 0xff])),
      attachment('b', CREATED_AT + 1000, new Uint8Array([0x4d, 0x61])),
      attachment('c', CREATED_AT + 2000, new Uint8Array([0x4d])),
    ]);

    const document = { mediaType: 'image/jpeg' };
    expect(await exporter.build('assessment-1')).toMatchObject({
      assessment: {
        documents: [
          {
            ...document,
            id: 'b',
            name: 'b.jpg',
            bytes: 2,
            addedAt: '2026-03-04T12:00:01.000Z',
            dataBase64: 'TWE=',
          },
          {
            ...document,
            id: 'c',
            name: 'c.jpg',
            bytes: 1,
            addedAt: '2026-03-04T12:00:02.000Z',
            dataBase64: 'TQ==',
          },
          {
            ...document,
            id: 'a',
            name: 'a.jpg',
            bytes: 3,
            addedAt: '2026-03-04T12:00:03.000Z',
            dataBase64: '/9j/',
          },
        ],
      },
    });
  });

  it.each([
    // The last three bytes straddle the first 0x8000 chunk.
    ['one byte past the first chunk', 0x8001],
    // Several whole chunks and a remainder.
    ['several chunks', 3 * 0x8000 + 3],
  ])('encodes a document %s without losing or repeating bytes', async (_, length) => {
    const { db, exporter } = setup();
    const content = new Uint8Array(length);
    content.set([0x4d, 0x61, 0x6e], length - 3);
    await db.physicalAssessments.add(record());
    await db.assessmentDocuments.add(attachment('large', CREATED_AT, content));

    const result = (await exporter.build('assessment-1')) as {
      assessment: { documents: { dataBase64: string }[] };
    };

    expect(result.assessment.documents[0]?.dataBase64).toBe('AAAA'.repeat(length / 3 - 1) + 'TWFu');
  });
});
