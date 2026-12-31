import { APP_CONFIG } from '../../../../core/config/app-config';
import { CALENDAR_ENTRIES_PATH, calendarEntryPath } from './calendar-api';

describe('calendar-api paths', () => {
  it('builds the entry path for a day key under the API base', () => {
    expect(CALENDAR_ENTRIES_PATH).toBe(`${APP_CONFIG.apiBase}/v1/training/calendar-entries`);
    expect(calendarEntryPath('2026-10-27')).toBe(`${CALENDAR_ENTRIES_PATH}/2026-10-27`);
  });

  it('encodes a reserved separator so the day key stays one path segment', () => {
    expect(calendarEntryPath('2026/10/27')).toBe(`${CALENDAR_ENTRIES_PATH}/2026%2F10%2F27`);
  });
});
