import { vi } from 'vitest';
import type {
  UniOverTvAcceptNotice,
  UniOverTvCleanup,
  UniOverTvListed,
  UniOverTvLivreRequest,
  UniOverTvLivreState,
  UniOverTvPairing,
  UniOverTvPermission,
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

/** What the app seals for a PC; only its form is real. */
export const SEALED = 'c2VhbGVk'.repeat(20);

/** What a cleanup reports, as the agent does. */
export const CLEANED: UniOverTvCleanup = {
  closedApps: 0,
  closedPackages: [],
  memoryBeforeMb: 256,
  memoryAfterMb: 640,
  freedMb: 384,
  failedSteps: [],
};

/** TV Livre on a TV that has it installed and still opens the factory home screen. */
export const LIVRE_STATE: UniOverTvLivreState = {
  supported: true,
  sdk: 34,
  installed: true,
  version: '0.80.0',
  isHome: false,
  disabledPackages: [],
  apps: [{ package: 'com.example.app', factory: false, disabled: false }],
  launcherLevel: 2,
  applyDeferred: false,
};

/** What the plugin rejects with: a closed code, as Capacitor delivers it. */
export function nativeError(code: string): Error {
  return Object.assign(new Error(code), { code });
}

/** What the app answers for the TV `id` in any account. */
export const hashOf = (id: string) => id.padEnd(64, '0').replace(/[^0-9a-f]/g, 'e');

/** The plugin of the app without a phone: the test decides what each method answers and which events it sends. */
export function createFakeTvPlugin(
  features: readonly string[] = ['key', 'text', 'launch', 'powerOff', 'wake'],
) {
  const tvs: UniOverTvListed[] = [];
  const listeners = new Map<string, Set<(event: never) => void>>();
  const answer = <T>(value: T) => vi.fn<(options: never) => Promise<T>>().mockResolvedValue(value);
  const info = (version: number, family: string) => ({
    version,
    needsPermission: false,
    families: [{ id: family, features }],
  });
  const plugin = {
    info: vi.fn().mockResolvedValue(info(2, 'android')),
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
    cleanup: answer(CLEANED),
    livre: vi
      .fn<(options: { id: string } & UniOverTvLivreRequest) => Promise<UniOverTvLivreState>>()
      .mockResolvedValue(LIVRE_STATE),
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
  const accountHash = vi.fn<(options: { id: string; account: string }) => Promise<unknown>>();
  return {
    ...plugin,
    accountHash,
    /** A version of the app that tells which TV of an account each one is. */
    tellsAccount: () => {
      accountHash.mockImplementation(async ({ id }) => ({ hash: hashOf(id) }));
      Object.assign(plugin, { accountHash });
    },
    /** A version of the app that reads the inputs of a TV. */
    tellsInputs: (answer: object) => {
      const inputs = vi.fn<(options: never) => Promise<object>>().mockResolvedValue(answer);
      const selectInput = vi.fn<(options: never) => Promise<object>>().mockResolvedValue({});
      Object.assign(plugin, { inputs, selectInput });
      return { inputs, selectInput };
    },
    /** A version of the app that gives the permission of a Samsung TV to a PC. */
    givesPermission: (version = 3) => {
      const givePermission = vi
        .fn<(options: UniOverTvPermission) => Promise<{ sealed: string }>>()
        .mockResolvedValue({ sealed: SEALED });
      plugin.info.mockResolvedValue(info(version, 'samsung'));
      Object.assign(plugin, { givePermission });
      return givePermission;
    },
    /** The app has this TV paired. */
    has: (id: string, name: string | null = 'Sala', family = 'android') =>
      tvs.push({ ...AWAY, id, name, family }),
    state: (id: string, status: Partial<UniOverTvStatus> = {}) =>
      emit('tvState', { ...REACHABLE, ...status, id }),
    pairing: (event: UniOverTvPairing) => emit('tvPairing', event),
    acceptance: (event: UniOverTvAcceptNotice) => emit('tvAccept', event),
    install: () => {
      (window as { Capacitor?: unknown }).Capacitor = {
        Plugins: { UniOverTv: plugin as unknown as UniOverTvPlugin },
      };
    },
    remove: () => delete (window as { Capacitor?: unknown }).Capacitor,
  };
}

export type FakeTvPlugin = ReturnType<typeof createFakeTvPlugin>;
