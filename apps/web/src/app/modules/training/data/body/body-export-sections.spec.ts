import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { ExportService } from '../export/export-service';
import { PHOTO_ENCODER, PhotoStore } from '../photos/photo-store';
import { TRAINING_DB } from '../training-db';
import { bodyEntryDto, setupBody } from './body-data-test-kit';
import { toLocalBodyEntry } from './body-entry';

describe('body export sections', () => {
  it('exports the live measurements oldest first and the profile, with the clock as an ISO text', async () => {
    const t = setupBody();
    const first = await t.repository.saveEntry({
      measuredOn: '2025-10-05',
      weightKg: 82.4,
      bodyFatPct: 16.9,
      fatMethod: 'navy',
      waistCm: 86,
      note: 'de manhã',
    });
    await t.repository.saveEntry({ measuredOn: '2025-09-20', weightKg: 83 });
    const gone = await t.repository.saveEntry({
      measuredOn: '2025-10-01',
      weightKg: 99,
      note: 'apagada',
    });
    if (gone.status === 'saved') await t.repository.softDeleteEntry(gone.entry.id);
    await t.profiles.save({
      heightCm: 180,
      birthDate: '1995-06-15',
      sex: 'male',
      activityFactor: 1.55,
    });

    const document = await TestBed.inject(ExportService).buildJson();
    const sections = document.sections as Record<string, unknown[]>;

    expect(first.status).toBe('saved');
    expect(
      (sections['bodyEntries'] as { measuredOn: string }[]).map((row) => row.measuredOn),
    ).toEqual(['2025-09-20', '2025-10-05']);
    expect(sections['bodyEntries'][1]).toEqual({
      id: first.status === 'saved' ? first.entry.id : '',
      measuredOn: '2025-10-05',
      weightKg: 82.4,
      bodyFatPct: 16.9,
      fatMethod: 'navy',
      waistCm: 86,
      neckCm: null,
      hipCm: null,
      armCm: null,
      thighCm: null,
      chestCm: null,
      abdomenCm: null,
      forearmCm: null,
      calfCm: null,
      armRightCm: null,
      armLeftCm: null,
      forearmRightCm: null,
      forearmLeftCm: null,
      thighRightCm: null,
      thighLeftCm: null,
      calfRightCm: null,
      calfLeftCm: null,
      chestSkinfoldMm: null,
      abdomenSkinfoldMm: null,
      thighSkinfoldMm: null,
      note: 'de manhã',
      updatedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });
    expect(sections['bodyProfile']).toEqual({
      heightCm: 180,
      birthDate: '1995-06-15',
      sex: 'male',
      activityFactor: 1.55,
      updatedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });
    // Medição apagada não vai no arquivo (nem o que ela guardava).
    expect(JSON.stringify(document)).not.toContain('apagada');
  });

  it('exports every measure an entry can hold', async () => {
    const t = setupBody();
    const measures = {
      waistCm: 86,
      neckCm: 39,
      hipCm: 98,
      armCm: 36,
      thighCm: 58,
      chestCm: 104,
      abdomenCm: 90,
      forearmCm: 29,
      calfCm: 38,
      armRightCm: 36.5,
      armLeftCm: 36.1,
      forearmRightCm: 29.4,
      forearmLeftCm: 29.2,
      thighRightCm: 58.5,
      thighLeftCm: 58.1,
      calfRightCm: 38.4,
      calfLeftCm: 38.2,
      chestSkinfoldMm: 9.5,
      abdomenSkinfoldMm: 15,
      thighSkinfoldMm: 12.5,
    };
    await t.repository.saveEntry({ measuredOn: '2025-10-05', ...measures });

    const document = await TestBed.inject(ExportService).buildJson();

    const sections = document.sections as Record<string, unknown[]>;
    expect(sections['bodyEntries'][0]).toMatchObject(measures);
  });

  it('breaks a same-day tie by the device clock and then by id', async () => {
    setupBody();
    const db = TestBed.inject(TRAINING_DB);
    const at = (id: string, hour: string) =>
      toLocalBodyEntry(bodyEntryDto(id, { clientUpdatedAt: `2026-10-01T${hour}:00:00Z` }));
    // Handed over against the expected order: the database alone would already return them by id.
    const rows = [at('a', '12'), at('c', '11'), at('b', '11')];
    vi.spyOn(db.bodyEntries, 'toArray').mockImplementation(
      () => Promise.resolve(rows) as ReturnType<typeof db.bodyEntries.toArray>,
    );

    const document = await TestBed.inject(ExportService).buildJson();

    const sections = document.sections as Record<string, { id: string }[]>;
    expect(sections['bodyEntries'].map((row) => row.id)).toEqual(['b', 'c', 'a']);
  });

  it('exports an empty note as null', async () => {
    const t = setupBody();
    await t.repository.saveEntry({ measuredOn: '2025-10-05', weightKg: 82.4, note: '' });

    const document = await TestBed.inject(ExportService).buildJson();

    const sections = document.sections as Record<string, unknown[]>;
    expect(sections['bodyEntries'][0]).toMatchObject({ note: null });
  });

  it('exports a measure missing from a stored row as null', async () => {
    setupBody();
    const db = TestBed.inject(TRAINING_DB);
    const row = toLocalBodyEntry(bodyEntryDto('a'));
    Reflect.deleteProperty(row, 'calfLeftCm');
    await db.bodyEntries.put(row);

    const document = await TestBed.inject(ExportService).buildJson();

    const sections = document.sections as Record<string, unknown[]>;
    expect(sections['bodyEntries'][0]).toHaveProperty('calfLeftCm', null);
  });

  it('leaves the progress photos out of the file', async () => {
    setupBody(undefined, [
      {
        provide: PHOTO_ENCODER,
        useValue: {
          encode: async () => ({
            blob: new Blob(['x'], { type: 'image/jpeg' }),
            width: 1280,
            height: 960,
          }),
        },
      },
    ]);
    const photo = await TestBed.inject(PhotoStore).add(
      new File(['x'], 'progress.jpg', { type: 'image/jpeg' }),
    );
    if (photo.status !== 'saved') throw new Error(`photo not saved: ${photo.status}`);

    const document = await TestBed.inject(ExportService).buildJson();

    expect(Object.keys(document.sections).filter((key) => /photo/i.test(key))).toEqual([]);
    expect(JSON.stringify(document)).not.toContain(photo.photo.id);
  });

  it('is empty without measurements and has a null profile until it is filled in', async () => {
    setupBody();

    const document = await TestBed.inject(ExportService).buildJson();

    expect(document.sections).toMatchObject({ bodyEntries: [], bodyProfile: null });
  });

  it('uses names that do not clash with the other sections of the file', async () => {
    setupBody();

    const keys = Object.keys((await TestBed.inject(ExportService).buildJson()).sections);

    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual(expect.arrayContaining(['bodyEntries', 'bodyProfile']));
  });
});
