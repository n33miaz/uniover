import { failurePhase, phoneFailurePhase } from './tv-adb-permission-failures';
import type { TvFailure } from './tv-errors';

describe('failurePhase', () => {
  const failure = (kind: TvFailure['kind'], help: TvFailure['help'] = 'unknown'): TvFailure =>
    ({ kind, help }) as TvFailure;

  it.each([
    ['adb-device-changed', 'notfound'],
    ['network', 'noanswer'],
    ['agent-offline', 'noanswer'],
    ['agent-reconnecting', 'noanswer'],
    ['timeout', 'noanswer'],
    ['agent-outdated', 'outdated'],
    ['unknown', 'failed'],
  ] as const)('shows %s as %s', (kind, phase) => {
    expect(failurePhase(failure(kind))).toBe(phase);
  });

  it('tells a TV that is off only when the kind does not already say more', () => {
    expect(failurePhase(failure('command-failed', 'tv-off'))).toBe('unreachable');
    expect(failurePhase(failure('timeout', 'tv-off'))).toBe('noanswer');
  });
});

describe('phoneFailurePhase', () => {
  it.each([
    ['adb_unauthorized', 'expired'],
    ['adb_unreachable', 'noprompt'],
    ['no_network', 'unreachable'],
    ['something_else', 'failed'],
  ])('shows %s as %s', (code, phase) => {
    expect(phoneFailurePhase({ code })).toBe(phase);
  });

  it('shows an error without a code as failed', () => {
    expect(phoneFailurePhase(new Error('boom'))).toBe('failed');
  });
});
