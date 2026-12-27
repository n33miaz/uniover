import type { TelemetryEvent } from './client-telemetry';
import { ClientTelemetryStorage, type QueuedEvent } from './client-telemetry-storage';

const LEGACY_KEY = 'uniover.telemetry.queue';
const LAST_ACCOUNT_KEY = 'uniover.telemetry.last-account';
const OTHER_KEY = 'uniover.telemetry.other';
const A = 'conta-a';
const B = 'conta/b';
const keyOf = (account: string) => `${LEGACY_KEY}.${encodeURIComponent(account)}`;

function queued(account: string, id: string): QueuedEvent {
  const event: TelemetryEvent = {
    id,
    at: '2026-01-01T00:00:00.000Z',
    kind: 'client-error',
    module: 'app',
    code: 'TypeError',
    status: null,
    traceId: null,
    transport: null,
    visibility: 'visible',
    route: '/',
    api: null,
    version: '1.0.0',
    grace: false,
  };
  return { account, event };
}

describe('ClientTelemetryStorage', () => {
  const clear = () => {
    for (const key of [LEGACY_KEY, LAST_ACCOUNT_KEY, OTHER_KEY, keyOf(A), keyOf(B)]) {
      window.localStorage.removeItem(key);
    }
  };
  let storage: ClientTelemetryStorage;

  beforeEach(() => {
    clear();
    storage = new ClientTelemetryStorage(document);
  });
  afterEach(clear);

  it('keeps one queue per account, under an encoded key', () => {
    storage.save(A, [queued(A, '1')]);
    storage.save(B, [queued(B, '2')]);

    expect(storage.load(A, 20)).toEqual([queued(A, '1')]);
    expect(storage.load(B, 20)).toEqual([queued(B, '2')]);
    expect(window.localStorage.getItem(keyOf(B))).not.toBeNull();
  });

  it('loads only the newest events, up to the given limit', () => {
    storage.save(A, [queued(A, '1'), queued(A, '2'), queued(A, '3')]);

    expect(storage.load(A, 2).map((item) => item.event.id)).toEqual(['2', '3']);
  });

  it('ignores events of another account and entries without the shape of an event', () => {
    const junk = [null, 'x', {}, { account: A }, { account: A, event: { id: 1 } }];
    window.localStorage.setItem(
      keyOf(A),
      JSON.stringify([...junk, queued(B, '1'), queued(A, '2')]),
    );

    expect(storage.load(A, 20)).toEqual([queued(A, '2')]);
  });

  it.each(['{broken', '{"a":1}'])('reads an unusable value as an empty queue: %s', (raw) => {
    window.localStorage.setItem(keyOf(A), raw);

    expect(storage.load(A, 20)).toEqual([]);
  });

  it('forgets the queue of every account and leaves the other keys', () => {
    storage.save(A, [queued(A, '1')]);
    storage.save(B, [queued(B, '2')]);
    storage.rememberAccount(A);
    window.localStorage.setItem(OTHER_KEY, 'x');

    storage.forgetQueues();

    expect(window.localStorage.getItem(keyOf(A))).toBeNull();
    expect(window.localStorage.getItem(keyOf(B))).toBeNull();
    expect(storage.lastAccount()).toBe(A);
    expect(window.localStorage.getItem(OTHER_KEY)).toBe('x');
  });

  it('removes only the queue saved without an account', () => {
    window.localStorage.setItem(LEGACY_KEY, '[]');
    storage.save(A, [queued(A, '1')]);

    storage.removeLegacyQueue();

    expect(window.localStorage.getItem(LEGACY_KEY)).toBeNull();
    expect(storage.load(A, 20)).toHaveLength(1);
  });

  it('remembers the last account, and an empty mark counts as none', () => {
    expect(storage.lastAccount()).toBeNull();
    storage.rememberAccount(B);
    expect(storage.lastAccount()).toBe(B);
    storage.rememberAccount('');
    expect(storage.lastAccount()).toBeNull();
  });

  it('never throws when the storage is blocked', () => {
    const blocked = {
      get defaultView(): Window {
        throw new DOMException('blocked', 'SecurityError');
      },
    } as unknown as Document;
    const denied = new ClientTelemetryStorage(blocked);

    expect(() => {
      denied.save(A, [queued(A, '1')]);
      denied.rememberAccount(A);
      denied.forgetQueues();
      denied.removeLegacyQueue();
    }).not.toThrow();
    expect(denied.load(A, 20)).toEqual([]);
    expect(denied.lastAccount()).toBeNull();
  });
});
