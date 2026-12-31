import {
  type CalendarEntryDto,
  type LocalCalendarEntry,
  calendarEntryBody,
  resolveCalendarEntry,
  toLocalCalendarEntry,
} from './calendar-entry';

const updatedAt = Date.UTC(2026, 9, 27, 12);
const clientUpdatedAt = Date.UTC(2026, 9, 27, 11);

const dto = (overrides: Partial<CalendarEntryDto> = {}): CalendarEntryDto => ({
  id: '0199e000-0000-7000-8000-000000000001',
  dayKey: '2026-10-27',
  absent: true,
  note: 'Travel',
  updatedAt: '2026-10-27T12:00:00.0000000+00:00',
  clientUpdatedAt: '2026-10-27T11:00:00.0000000+00:00',
  deleted: false,
  ...overrides,
});

const entry = (overrides: Partial<LocalCalendarEntry> = {}): LocalCalendarEntry => ({
  id: '2026-10-27',
  dayKey: '2026-10-27',
  absent: true,
  note: 'Travel',
  updatedAt,
  clientUpdatedAt,
  deletedAt: null,
  ...overrides,
});

describe('toLocalCalendarEntry', () => {
  it('keys a live entry by its day', () => {
    expect(toLocalCalendarEntry(dto())).toEqual(entry());
  });

  it.each(['updatedAt', 'clientUpdatedAt'] as const)('rejects an unparseable %s', (field) => {
    expect(toLocalCalendarEntry(dto({ [field]: 'not a date' }))).toBeNull();
  });

  it.each([null, undefined])('turns a %s note into an empty one', (note) => {
    expect(toLocalCalendarEntry(dto({ note }))?.note).toBe('');
  });

  it('clears a deleted entry and dates the deletion by updatedAt', () => {
    expect(toLocalCalendarEntry(dto({ deleted: true }))).toEqual(
      entry({ absent: false, note: '', deletedAt: updatedAt }),
    );
  });
});

describe('calendarEntryBody', () => {
  it('trims the note and writes the client instant as ISO-8601', () => {
    expect(calendarEntryBody(entry({ note: '  Travel \n' }))).toEqual({
      absent: true,
      note: 'Travel',
      clientUpdatedAt: '2026-10-27T11:00:00.000Z',
      deleted: false,
    });
  });

  it('sends a whitespace-only note as null', () => {
    expect(calendarEntryBody(entry({ note: ' \t\n ' })).note).toBeNull();
  });

  it('drops the absence and the note of a deleted entry', () => {
    expect(calendarEntryBody(entry({ deletedAt: updatedAt }))).toEqual({
      absent: false,
      note: null,
      clientUpdatedAt: '2026-10-27T11:00:00.000Z',
      deleted: true,
    });
  });
});

describe('resolveCalendarEntry', () => {
  const older = entry({ note: 'older' });
  const newer = entry({ note: 'newer', clientUpdatedAt: clientUpdatedAt + 1 });

  it('keeps a newer local entry', () => {
    expect(resolveCalendarEntry(newer, older)).toBe(newer);
  });

  it('takes a newer remote entry', () => {
    expect(resolveCalendarEntry(older, newer)).toBe(newer);
  });

  it('prefers the remote entry on a tie', () => {
    const local = entry({ note: 'local' });
    const remote = entry({ note: 'remote' });

    expect(resolveCalendarEntry(local, remote)).toBe(remote);
  });
});
