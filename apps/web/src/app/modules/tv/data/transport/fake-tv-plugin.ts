import { vi } from 'vitest';
import type {
  UniOverTvListed,
  UniOverTvPairing,
  UniOverTvPlugin,
  UniOverTvStatus,
} from '../../../../core/native/native-plugins';

export const REACHABLE: UniOverTvStatus = {
  reachable: true,
  needsPairing: false,
  needsPermission: false,
  power: 'on',
  app: null,
  volume: 22,
};

const AWAY: UniOverTvStatus = { ...REACHABLE, reachable: false, power: 'unknown', volume: null };

/** What the plugin rejects with: a closed code, as Capacitor delivers it. */
export function nativeError(code: string): Error {
  return Object.assign(new Error(code), { code });
}

/** The plugin of the app without a phone: the test decides what each method answers and which events it sends. */
export function createFakeTvPlugin(
  features: readonly string[] = ['key', 'text', 'launch', 'powerOff', 'wake'],
) {
  const tvs: UniOverTvListed[] = [];
  const listeners = new Map<string, Set<(event: never) => void>>();
  const answer = <T>(value: T) => vi.fn<(options: never) => Promise<T>>().mockResolvedValue(value);
  const plugin = {
    info: vi.fn().mockResolvedValue({
      version: 2,
      needsPermission: false,
      families: [{ id: 'android', features }],
    }),
    list: vi.fn(async () => ({ tvs: [...tvs] })),
    discover: answer({ tvs: [{ id: 'f1', family: 'android', name: 'Sala' }] }),
    pairStart: answer({ method: 'code' }),
    pairFinish: vi.fn<(options: { id: string; code: string }) => Promise<unknown>>(async () => {
      const tv = { id: 'n1', family: 'android', name: 'Sala' };
      if (!tvs.some((known) => known.id === tv.id)) tvs.push({ ...AWAY, ...tv });
      return { tv };
    }),
    pairCancel: answer(undefined),
    wake: answer(REACHABLE),
    key: answer({}),
    text: answer({}),
    launch: answer({}),
    apps: answer({ apps: [{ id: 'com.example.app', name: 'Exemplo' }] }),
    openSettings: answer({}),
    allowAdb: answer({}),
    cancelAdb: answer(undefined),
    powerOff: answer({ outcome: 'off' }),
    forget: vi.fn(async ({ id }: { id: string }) => {
      tvs.splice(0, tvs.length, ...tvs.filter((tv) => tv.id !== id));
      return {};
    }),
    addListener: vi.fn((name: string, listener: (event: never) => void) => {
      const set = listeners.get(name) ?? new Set();
      listeners.set(name, set.add(listener));
      return { remove: () => set.delete(listener) };
    }),
  };
  const emit = (name: string, event: unknown) =>
    listeners.get(name)?.forEach((listener) => listener(event as never));
  return {
    ...plugin,
    /** The app has this TV paired. */
    has: (id: string, name: string | null = 'Sala', family = 'android') =>
      tvs.push({ ...AWAY, id, name, family }),
    state: (id: string, status: Partial<UniOverTvStatus> = {}) =>
      emit('tvState', { ...REACHABLE, ...status, id }),
    pairing: (event: UniOverTvPairing) => emit('tvPairing', event),
    install: () => {
      (window as { Capacitor?: unknown }).Capacitor = {
        Plugins: { UniOverTv: plugin as unknown as UniOverTvPlugin },
      };
    },
    remove: () => delete (window as { Capacitor?: unknown }).Capacitor,
  };
}

export type FakeTvPlugin = ReturnType<typeof createFakeTvPlugin>;
