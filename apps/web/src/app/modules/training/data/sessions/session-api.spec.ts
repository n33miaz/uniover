import { APP_CONFIG } from '../../../../core/config/app-config';
import { SESSIONS_PATH, SETS_PATH, sessionPath, setPath } from './session-api';

describe('session-api paths', () => {
  it('builds the collection paths from the API base', () => {
    expect(SESSIONS_PATH).toBe(`${APP_CONFIG.apiBase}/v1/training/sessions`);
    expect(SETS_PATH).toBe(`${APP_CONFIG.apiBase}/v1/training/sets`);
  });

  it('builds a session path and encodes special characters in its ID', () => {
    expect(sessionPath('session-1')).toBe(`${SESSIONS_PATH}/session-1`);
    expect(sessionPath('session /?# value')).toBe(`${SESSIONS_PATH}/session%20%2F%3F%23%20value`);
  });

  it('builds a set path and encodes both IDs', () => {
    expect(setPath('session-1', 'set-2')).toBe(`${SESSIONS_PATH}/session-1/sets/set-2`);
    expect(setPath('session /?# value', 'set /?# value')).toBe(
      `${SESSIONS_PATH}/session%20%2F%3F%23%20value/sets/set%20%2F%3F%23%20value`,
    );
  });
});