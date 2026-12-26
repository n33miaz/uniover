import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClientTelemetry } from '../../../core/telemetry/client-telemetry';
import { TV_CONFIG } from './tv-config';
import { TvStoreNotices, isUnsupportedKey, unsupportedKeyMessage } from './tv-store-notices';

const NOTICE_MS = 1_000;

function setup() {
  const record = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      { provide: ClientTelemetry, useValue: { record } },
      { provide: TV_CONFIG, useValue: { noticeMs: NOTICE_MS } },
    ],
  });
  const notices = TestBed.runInInjectionContext(() => new TvStoreNotices());
  return { notices, record };
}

const failed = (error: unknown) => new HttpErrorResponse({ status: 502, error });

describe('isUnsupportedKey', () => {
  it.each([
    ['nothing', undefined],
    ['a plain error', new Error('unsupported')],
    ['a look-alike object', { error: { agentError: 'unsupported' } }],
    ['an empty body', failed(null)],
    ['a text body', failed('unsupported')],
    ['a body without a code', failed({})],
    ['another refused operation', failed({ agentError: 'text_key_unsupported' })],
    ['an unknown code', failed({ agentError: 'something-new' })],
  ])('says no to %s', (_name, error) => {
    expect(isUnsupportedKey(error)).toBe(false);
  });

  it('says yes to the exact code', () => {
    expect(isUnsupportedKey(failed({ agentError: 'unsupported' }))).toBe(true);
  });
});

describe('TvStoreNotices', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('gives a newer notice its full time', () => {
    const { notices } = setup();
    notices.show('info', 'first');
    vi.advanceTimersByTime(NOTICE_MS - 1);
    notices.show('error', 'second');

    vi.advanceTimersByTime(NOTICE_MS - 1);
    expect(notices.current()).toEqual({ kind: 'error', text: 'second' });

    vi.advanceTimersByTime(1);
    expect(notices.current()).toBeNull();
  });

  it('can be cleared repeatedly and leaves no timer behind', () => {
    const { notices } = setup();
    notices.clear();
    notices.show('info', 'first');

    notices.clear();
    notices.clear();

    expect(notices.current()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('records a refused key and says what to do', () => {
    const { notices, record } = setup();

    notices.refuseKey('VOLUME_DOWN');

    expect(record).toHaveBeenCalledWith({
      kind: 'command-failure',
      module: 'tv',
      code: 'unsupported',
    });
    expect(notices.current()).toEqual({
      kind: 'error',
      text: unsupportedKeyMessage('VOLUME_DOWN'),
    });
  });

  it('counts an expired key exactly five seconds old', () => {
    const { notices } = setup();
    notices.expiredKey();
    vi.advanceTimersByTime(2_500);
    notices.expiredKey();
    vi.advanceTimersByTime(2_500);

    notices.expiredKey();

    expect(notices.current()?.kind).toBe('error');
  });

  it('stays quiet for as long as the same burst goes on', () => {
    const { notices } = setup();
    for (let i = 0; i < 3; i++) notices.expiredKey();
    notices.clear();

    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(4_000);
      notices.expiredKey();
      expect(notices.current()).toBeNull();
    }
  });
});
