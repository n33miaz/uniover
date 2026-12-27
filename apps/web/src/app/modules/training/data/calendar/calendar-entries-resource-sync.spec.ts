import { TestBed } from '@angular/core/testing';
import { TRAINING_RESOURCE_SYNCS } from '../sync/resource-sync';
import { setupTraining } from '../sync/training-test-kit';
import { CalendarEntriesResourceSync } from './calendar-entries-resource-sync';
import type { CalendarEntryDto } from './calendar-entry';
import { CalendarEntryRepository } from './calendar-entry-repository';

const dto = (dayKey: string, overrides: Partial<CalendarEntryDto> = {}): CalendarEntryDto => ({
  id: `server-${dayKey}`,
  dayKey,
  absent: true,
  note: null,
  updatedAt: '2026-10-27T12:00:00Z',
  clientUpdatedAt: '2026-10-27T12:00:00Z',
  deleted: false,
  ...overrides,
});

function setup() {
  const t = setupTraining();
  return {
    ...t,
    calendar: TestBed.inject(TRAINING_RESOURCE_SYNCS).find(
      (r) => r instanceof CalendarEntriesResourceSync,
    )!,
    repository: TestBed.inject(CalendarEntryRepository),
  };
}

describe('calendar entries resource sync', () => {
  it('stores each pulled day under its civil date', async () => {
    const t = setup();

    await t.calendar.merge([dto('2026-10-26'), dto('2026-10-27', { note: 'Viagem' })]);

    expect(await t.repository.between('2026-10-26', '2026-10-27')).toMatchObject([
      { id: '2026-10-26', absent: true, note: '' },
      { id: '2026-10-27', absent: true, note: 'Viagem' },
    ]);
  });

  it('skips a day with an unreadable timestamp and keeps the rest of the page', async () => {
    const t = setup();

    await t.calendar.merge([
      dto('2026-10-25', { updatedAt: 'x' }),
      dto('2026-10-26', { clientUpdatedAt: 'x' }),
      dto('2026-10-27'),
    ]);

    expect((await t.trainingDb.calendarEntries.toArray()).map((row) => row.id)).toEqual([
      '2026-10-27',
    ]);
  });

  it('rejects the page when the device cannot store it, so the cursor does not move on', async () => {
    const t = setup();
    t.trainingDb.close();

    await expect(t.calendar.merge([dto('2026-10-27')])).rejects.toMatchObject({
      name: 'DatabaseClosedError',
    });
  });
});
