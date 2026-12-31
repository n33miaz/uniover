import { DEFAULT_ACTIVITY_FACTOR } from '../../domain/body/body-limits';
import { bodyProfileDto } from './body-data-test-kit';
import {
  BODY_PROFILE_ROW_ID,
  type LocalBodyProfile,
  resolveBodyProfile,
  toBodyProfileBody,
  toLocalBodyProfile,
} from './body-profile';

const UPDATED_AT = Date.UTC(2026, 9, 1, 10, 0, 0);
const CLIENT_UPDATED_AT = Date.UTC(2026, 8, 30, 8, 15, 30, 250);

const row = (overrides: Partial<LocalBodyProfile> = {}): LocalBodyProfile => ({
  id: BODY_PROFILE_ROW_ID,
  heightCm: 180,
  birthDate: '1995-06-15',
  sex: 'male',
  activityFactor: 1.4,
  updatedAt: UPDATED_AT,
  clientUpdatedAt: CLIENT_UPDATED_AT,
  ...overrides,
});

describe('toLocalBodyProfile', () => {
  it.each([null, undefined, '', 'tall'])('ignores a profile whose height is %j', (heightCm) => {
    const dto = bodyProfileDto({ heightCm: heightCm as unknown as number });

    expect(toLocalBodyProfile(dto)).toBeNull();
  });

  it('ignores a profile with a sex this version does not know', () => {
    expect(toLocalBodyProfile(bodyProfileDto({ sex: 'unspecified' }))).toBeNull();
  });

  it('maps every field to the single local row', () => {
    const dto = bodyProfileDto({
      heightCm: '175.5',
      birthDate: '1990-01-31',
      sex: 'female',
      activityFactor: '1.2',
      updatedAt: '2026-10-01T10:00:00.0000000+00:00',
      clientUpdatedAt: '2026-09-30T08:15:30.2500000+00:00',
    });

    expect(toLocalBodyProfile(dto)).toEqual({
      id: BODY_PROFILE_ROW_ID,
      heightCm: 175.5,
      birthDate: '1990-01-31',
      sex: 'female',
      activityFactor: 1.2,
      updatedAt: UPDATED_AT,
      clientUpdatedAt: CLIENT_UPDATED_AT,
    });
  });

  it.each([null, undefined, '', 'high'])(
    'assumes the default activity factor when the server sends %j',
    (activityFactor) => {
      const dto = bodyProfileDto({ activityFactor: activityFactor as unknown as number });

      expect(toLocalBodyProfile(dto)?.activityFactor).toBe(DEFAULT_ACTIVITY_FACTOR);
    },
  );

  it('reads an unparseable server clock as zero', () => {
    const dto = bodyProfileDto({
      updatedAt: 'yesterday',
      clientUpdatedAt: '2026-09-30T08:15:30.250Z',
    });

    expect(toLocalBodyProfile(dto)).toMatchObject({
      updatedAt: 0,
      clientUpdatedAt: CLIENT_UPDATED_AT,
    });
  });

  it('falls back to the server clock when the device clock is unparseable', () => {
    const dto = bodyProfileDto({
      updatedAt: '2026-10-01T10:00:00Z',
      clientUpdatedAt: 'yesterday',
    });

    expect(toLocalBodyProfile(dto)?.clientUpdatedAt).toBe(UPDATED_AT);
  });
});

describe('toBodyProfileBody', () => {
  it('sends the whole profile with the device clock as an ISO-8601 timestamp', () => {
    expect(toBodyProfileBody(row())).toEqual({
      heightCm: 180,
      birthDate: '1995-06-15',
      sex: 'male',
      activityFactor: 1.4,
      clientUpdatedAt: '2026-09-30T08:15:30.250Z',
    });
  });
});

describe('resolveBodyProfile', () => {
  const local = row({ heightCm: 180 });

  it('keeps the local profile when it is newer', () => {
    const remote = row({ heightCm: 170, clientUpdatedAt: CLIENT_UPDATED_AT - 1 });

    expect(resolveBodyProfile(local, remote)).toBe(local);
  });

  it('takes the remote profile when it is newer', () => {
    const remote = row({ heightCm: 170, clientUpdatedAt: CLIENT_UPDATED_AT + 1 });

    expect(resolveBodyProfile(local, remote)).toBe(remote);
  });

  it('takes the remote profile on a tie', () => {
    const remote = row({ heightCm: 170 });

    expect(resolveBodyProfile(local, remote)).toBe(remote);
  });
});
