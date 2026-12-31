import { InjectionToken } from '@angular/core';

/** Read at each opening or renewal so a caller can supply short-lived TURN credentials. */
export const PC_DIRECT_ICE_SERVERS = new InjectionToken<() => readonly RTCIceServer[]>(
  'PC_DIRECT_ICE_SERVERS',
  { providedIn: 'root', factory: () => () => [] },
);

const ICE_URI =
  /^(stun|stuns|turn|turns):(\[[\da-fA-F:.]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?(\?transport=(?:tcp|udp))?$/;
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

function validIceUrl(url: unknown): url is string {
  if (typeof url !== 'string' || /\s/.test(url)) return false;
  const match = ICE_URI.exec(url);
  if (!match) return false;
  const [, scheme, host, port, transport] = match;
  if (!host || (transport && scheme?.startsWith('stun'))) return false;
  if (port && (+port === 0 || +port > 65535)) return false;
  if (host.startsWith('[')) {
    try {
      return new URL(`http://${host}`).hostname.startsWith('[');
    } catch {
      return false;
    }
  }
  const name = host.replace(/\.$/, '');
  const labels = name.split('.');
  if (/^[\d.]+$/.test(name)) {
    return (
      labels.length === 4 && labels.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && +part <= 255)
    );
  }
  return name.length <= 253 && labels.every((label) => DNS_LABEL.test(label));
}

export function configuredPeer(
  factory: () => RTCPeerConnection,
  servers: readonly RTCIceServer[],
): RTCPeerConnection {
  const invalid = () => new Error('invalid_pc_direct_ice_servers');
  if (!Array.isArray(servers)) throw invalid();
  for (const server of servers as readonly RTCIceServer[]) {
    if (
      !server ||
      typeof server !== 'object' ||
      Object.keys(server).some((key) => !['urls', 'username', 'credential'].includes(key))
    )
      throw invalid();
    const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
    if (!urls.length || !Array.from(urls).every(validIceUrl)) throw invalid();
    for (const field of ['username', 'credential'] as const) {
      if (field in server && typeof server[field] !== 'string') throw invalid();
    }
  }
  const peer = factory();
  if (servers.length) {
    try {
      peer.setConfiguration({ iceServers: [...servers] });
    } catch {
      peer.close();
      throw invalid();
    }
  }
  return peer;
}
