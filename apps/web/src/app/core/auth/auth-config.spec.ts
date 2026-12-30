import { TestBed } from '@angular/core/testing';
import { LOGOUT_WAIT_MS } from './auth-api';
import { AUTH_CONFIG, AuthConfig } from './auth-config';

describe('AUTH_CONFIG', () => {
  it('provides the default timing values through dependency injection', () => {
    expect(TestBed.inject(AUTH_CONFIG)).toEqual({
      initTimeoutMs: 3_000,
      renewWaitMs: 15_000,
      logoutWaitMs: LOGOUT_WAIT_MS,
      conflictRetryMs: 250,
      lostResponseRetryMs: 6_000,
      pendingRetryMs: 15_000,
      renewAtRatio: 0.8,
      minLeadMs: 60_000,
      userMaxAgeMs: 30_000,
      userMinGapMs: 5_000,
    });
    expect(TestBed.inject(AUTH_CONFIG).lostResponseRetryMs).toBeGreaterThan(3_000);
  });

  it('uses a custom config provided by the testing module', () => {
    const customConfig: AuthConfig = {
      initTimeoutMs: 1_000,
      renewWaitMs: 2_000,
      logoutWaitMs: 3_000,
      conflictRetryMs: 100,
      lostResponseRetryMs: 4_000,
      pendingRetryMs: 5_000,
      renewAtRatio: 0.7,
      minLeadMs: 6_000,
      userMaxAgeMs: 7_000,
      userMinGapMs: 800,
    };

    TestBed.configureTestingModule({
      providers: [{ provide: AUTH_CONFIG, useValue: customConfig }],
    });

    expect(TestBed.inject(AUTH_CONFIG)).toBe(customConfig);
  });
});
