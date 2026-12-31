import { describe, expect, it, vi } from 'vitest';
import { configuredPeer } from './direct-ice-servers';

function fakePeer() {
  const setConfiguration = vi.fn();
  const close = vi.fn();
  const peer = { setConfiguration, close } as unknown as RTCPeerConnection;
  return { peer, factory: vi.fn(() => peer), setConfiguration, close };
}

const list = (value: unknown) => value as RTCIceServer[];

describe('configuredPeer', () => {
  it('returns the factory peer configured with a copy of the list', () => {
    const { peer, factory, setConfiguration, close } = fakePeer();
    const servers = [{ urls: 'stun:ice.example' }];

    expect(configuredPeer(factory, servers)).toBe(peer);

    const [configuration] = setConfiguration.mock.calls[0]!;
    expect(configuration).toEqual({ iceServers: servers });
    expect(configuration.iceServers).not.toBe(servers);
    expect(close).not.toHaveBeenCalled();
  });

  it.each([
    'stun:192.0.2.1',
    'stun:255.255.255.255:65535',
    'turn:[2001:db8::1]:3478?transport=udp',
    'stuns:ice.example.',
    'turns:Relay-1.Example:1',
    `stun:${'a'.repeat(63)}.example`,
  ])('accepts %s', (urls) => {
    const { factory, setConfiguration } = fakePeer();

    configuredPeer(factory, [{ urls }]);

    expect(setConfiguration).toHaveBeenCalledExactlyOnceWith({ iceServers: [{ urls }] });
  });

  it.each([
    ['a missing list', undefined],
    ['a single server outside a list', { urls: 'stun:ice.example' }],
    ['a null server', [null]],
    ['a string server', ['stun:ice.example']],
    ['an unknown server key', [{ urls: 'stun:ice.example', credentialType: 'password' }]],
    ['a server without urls', [{}]],
    ['a URL with a trailing space', [{ urls: 'stun:ice.example ' }]],
    ['a port above the range', [{ urls: 'stun:ice.example:65536' }]],
    ['a transport on stuns', [{ urls: 'stuns:ice.example?transport=tcp' }]],
    ['a three-part IPv4 address', [{ urls: 'stun:192.0.2' }]],
    ['an IPv4 part with a leading zero', [{ urls: 'stun:192.0.02.1' }]],
    ['an IPv4 address in brackets', [{ urls: 'stun:[192.0.2.1]' }]],
    ['a label starting with a hyphen', [{ urls: 'stun:-ice.example' }]],
    ['an empty label', [{ urls: 'stun:ice..example' }]],
    ['a label above 63 characters', [{ urls: `stun:${'a'.repeat(64)}.example` }]],
    ['a name above 253 characters', [{ urls: `stun:${'abcdefg.'.repeat(32)}example` }]],
  ])('rejects %s without creating a peer', (_case, servers) => {
    const { factory } = fakePeer();

    expect(() => configuredPeer(factory, list(servers))).toThrowError(
      'invalid_pc_direct_ice_servers',
    );
    expect(factory).not.toHaveBeenCalled();
  });

  it('closes the peer and hides the browser error when configuration fails', () => {
    const { factory, setConfiguration, close } = fakePeer();
    setConfiguration.mockImplementation(() => {
      throw new Error('relay.example rejected');
    });

    expect(() => configuredPeer(factory, [{ urls: 'turn:relay.example' }])).toThrowError(
      /^invalid_pc_direct_ice_servers$/,
    );
    expect(close).toHaveBeenCalledOnce();
  });
});
