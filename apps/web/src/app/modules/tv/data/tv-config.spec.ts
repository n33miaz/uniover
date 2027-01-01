import { TestBed } from '@angular/core/testing';
import { TV_CONFIG } from './tv-config';

describe('TV_CONFIG', () => {
  const config = () => TestBed.inject(TV_CONFIG);

  it('provides the default timings and limits without any registration', () => {
    expect(config()).toEqual({
      skeletonDelayMs: 200,
      readTimeoutMs: 8_000,
      wakingTimeoutMs: 60_000,
      powerOnExpectMs: 30_000,
      powerOffExpectMs: 8_000,
      powerRereadMs: 2_000,
      tvOffDim: 0.55,
      retryMaxMs: 25_000,
      stateFreshMs: 60_000,
      hibernateMinutes: 5,
      wakeIntervalMs: 120_000,
      permissionCheckMs: 15_000,
      presenceMinIntervalMs: 5_000,
      presenceMaxWaitMs: 1_500,
      repeatDelayMs: 400,
      repeatIntervalMs: 250,
      noticeMs: 6_000,
      textTailMs: 100,
      textMaxRequests: 40,
      textWindowMs: 10_000,
      textRetryMs: [1_000, 2_000, 4_000, 5_000],
      textSlowMs: 800,
      textSettledMs: 400,
      retrySpinMs: 1_300,
      maxKeysInFlight: 3,
    });
  });

  it('leaves room under the server limit of 300 commands a minute for keys and apps', () => {
    const { textMaxRequests, textWindowMs } = config();

    const textPerMinute = (textMaxRequests * 60_000) / textWindowMs;

    expect(textPerMinute).toBeLessThanOrEqual(240);
  });
});
