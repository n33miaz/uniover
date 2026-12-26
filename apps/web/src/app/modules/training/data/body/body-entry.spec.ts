import { bodyEntryDto } from './body-data-test-kit';
import {
  BODY_MEASURE_FIELDS,
  type BodyEntryDto,
  asTombstone,
  resolveBodyEntry,
  toBodyEntryBody,
  toLocalBodyEntry,
} from './body-entry';

/** A different value per measure, so that a field copied from the wrong one shows up. */
const measures = Object.fromEntries(BODY_MEASURE_FIELDS.map((field, index) => [field, index + 11]));

const fullDto = (overrides: Partial<BodyEntryDto> = {}) =>
  bodyEntryDto('a', {
    ...measures,
    weightKg: 82.4,
    bodyFatPct: 16.9,
    fatMethod: 'navy',
    note: 'manhã',
    ...overrides,
  });

const emptyMeasures = Object.fromEntries(BODY_MEASURE_FIELDS.map((field) => [field, null]));

describe('BODY_MEASURE_FIELDS', () => {
  it('lists every tape and skinfold field of the API response', () => {
    const inResponse = Object.keys(bodyEntryDto('a')).filter((key) => /(Cm|Mm)$/.test(key));

    expect([...BODY_MEASURE_FIELDS].sort()).toEqual(inResponse.sort());
  });
});

describe('asTombstone', () => {
  it('empties every health value, keeps identity and day and leaves the source row alone', () => {
    const row = toLocalBodyEntry(fullDto());
    const copy = { ...row };

    expect(asTombstone(row, 1234)).toEqual({
      ...emptyMeasures,
      id: 'a',
      measuredOn: row.measuredOn,
      weightKg: null,
      bodyFatPct: null,
      fatMethod: null,
      note: '',
      updatedAt: 1234,
      clientUpdatedAt: 1234,
      deletedAt: 1234,
    });
    expect(row).toEqual(copy);
  });
});

describe('toLocalBodyEntry', () => {
  it('copies each measure into its own field', () => {
    expect(toLocalBodyEntry(fullDto())).toMatchObject(measures);
  });

  it('drops every value of a deleted response and dates the deletion by the server', () => {
    const row = toLocalBodyEntry(
      fullDto({
        deleted: true,
        updatedAt: '2026-10-02T10:00:00Z',
        clientUpdatedAt: '2026-10-01T10:00:00Z',
      }),
    );

    expect(row).toMatchObject({
      ...emptyMeasures,
      weightKg: null,
      bodyFatPct: null,
      fatMethod: null,
      note: '',
      deletedAt: Date.parse('2026-10-02T10:00:00Z'),
      clientUpdatedAt: Date.parse('2026-10-01T10:00:00Z'),
    });
  });

  it('keeps zero and reads empty or unreadable numbers as missing', () => {
    expect(
      toLocalBodyEntry(fullDto({ weightKg: 0, waistCm: '0', neckCm: '', hipCm: 'abc' })),
    ).toMatchObject({ weightKg: 0, waistCm: 0, neckCm: null, hipCm: null });
  });

  it('falls back to the server instant, then to zero, when an instant is unreadable', () => {
    expect(
      toLocalBodyEntry(fullDto({ updatedAt: '2026-10-02T10:00:00Z', clientUpdatedAt: 'x' }))
        .clientUpdatedAt,
    ).toBe(Date.parse('2026-10-02T10:00:00Z'));
    expect(toLocalBodyEntry(fullDto({ updatedAt: '', clientUpdatedAt: '' }))).toMatchObject({
      updatedAt: 0,
      clientUpdatedAt: 0,
      deletedAt: null,
    });
  });

  it('cuts the seven fraction digits of the server to milliseconds', () => {
    expect(
      toLocalBodyEntry(fullDto({ updatedAt: '2026-10-01T10:00:00.1234567+00:00' })).updatedAt,
    ).toBe(Date.parse('2026-10-01T10:00:00.123Z'));
  });
});

describe('toBodyEntryBody', () => {
  it('sends each value under its own name, without the server clock or the local id', () => {
    const body = toBodyEntryBody(toLocalBodyEntry(fullDto()));

    expect(body).toEqual({
      ...measures,
      measuredOn: '2026-10-01',
      weightKg: 82.4,
      bodyFatPct: 16.9,
      fatMethod: 'navy',
      note: 'manhã',
      clientUpdatedAt: '2026-10-01T10:00:00.000Z',
      deleted: false,
    });
  });

  it('sends no value of a deleted row, even one that still holds them', () => {
    const row = { ...toLocalBodyEntry(fullDto()), deletedAt: 0 };

    expect(toBodyEntryBody(row)).toMatchObject({
      ...emptyMeasures,
      weightKg: null,
      bodyFatPct: null,
      fatMethod: null,
      note: null,
      deleted: true,
    });
  });

  it('trims the note and sends null for a blank one', () => {
    const row = toLocalBodyEntry(fullDto());

    expect(toBodyEntryBody({ ...row, note: '  jejum \n' }).note).toBe('jejum');
    expect(toBodyEntryBody({ ...row, note: ' \n\t ' }).note).toBeNull();
  });
});

describe('resolveBodyEntry', () => {
  const local = toLocalBodyEntry(fullDto({ weightKg: 80 }));
  const remote = toLocalBodyEntry(fullDto({ weightKg: 81 }));

  it('gives a tie to the server', () => {
    expect(resolveBodyEntry(local, remote)).toBe(remote);
  });

  it('keeps a newer local tombstone over an older remote edit', () => {
    const tombstone = asTombstone(local, remote.clientUpdatedAt + 1);

    expect(resolveBodyEntry(tombstone, remote)).toBe(tombstone);
  });
});
