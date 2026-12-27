import { HomeAgentCache } from './home-agent-cache';

const PREFIX = 'uniover.home.agent.v2.';

describe('HomeAgentCache', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  it('remembers each account apart', () => {
    const cache = new HomeAgentCache(document);
    cache.write('a', 'online');
    cache.write('b', 'none');

    expect(cache.read('a')).toBe('online');
    expect(cache.read('b')).toBe('none');
    expect(cache.read('c')).toBeNull();
  });

  it('ignores an unknown state and a missing account', () => {
    const cache = new HomeAgentCache(document);
    cache.write('a', 'offline');
    cache.write('a', 'unknown');
    cache.write(null, 'online');
    cache.write(undefined, 'online');

    expect(cache.read('a')).toBe('offline');
    expect(cache.read(null)).toBeNull();
    expect(localStorage.length).toBe(1);
  });

  it('rejects a stored value it does not know', () => {
    localStorage.setItem(`${PREFIX}a`, 'maybe');

    expect(new HomeAgentCache(document).read('a')).toBeNull();
  });

  it('forgets one account and drops the old shared key', () => {
    const cache = new HomeAgentCache(document);
    cache.write('a', 'online');
    cache.write('b', 'online');
    localStorage.setItem('uniover.home.agent.v1', 'online');

    cache.forget('a');
    cache.dropLegacy();

    expect(cache.read('a')).toBeNull();
    expect(cache.read('b')).toBe('online');
    expect(localStorage.getItem('uniover.home.agent.v1')).toBeNull();
  });

  it('works without a usable storage', () => {
    const blocked = {
      get defaultView(): never {
        throw new Error('blocked');
      },
    } as unknown as Document;
    const cache = new HomeAgentCache(blocked);

    cache.write('a', 'online');
    cache.forget('a');
    cache.dropLegacy();

    expect(cache.read('a')).toBeNull();
  });
});
