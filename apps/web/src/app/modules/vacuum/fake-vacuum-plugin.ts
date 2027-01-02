import { vi } from 'vitest';
import type {
  UniOverVacuumFound,
  UniOverVacuumPlugin,
  UniOverVacuumRef,
} from '../../core/native/native-plugins';
import { robotControls } from './vacuum-test-kit';

/** What the plugin rejects with: a closed code, as Capacitor delivers it. */
export function nativeError(code: string): Error {
  return Object.assign(new Error(code), { code });
}

export const FOUND: UniOverVacuumFound = {
  id: 'f1',
  family: 'tuya',
  name: 'Smart 700',
  version: '3.3',
  known: true,
};
export const UNKNOWN: UniOverVacuumFound = {
  id: 'f2',
  family: 'tuya',
  name: null,
  version: '3.5',
  known: false,
};

/** The plugin of the app without a phone: the test decides what each method answers. */
export function createFakeVacuumPlugin(...units: UniOverVacuumRef[]) {
  const kept = [...units];
  const connected = async () => {
    const unit = { id: 'n1', family: 'tuya', name: 'Smart 700' };
    if (!kept.some(({ id }) => id === unit.id)) kept.push(unit);
    return { unit };
  };
  const plugin = {
    info: vi
      .fn<UniOverVacuumPlugin['info']>()
      .mockResolvedValue({ version: 1, needsPermission: false }),
    list: vi.fn<UniOverVacuumPlugin['list']>(async () => ({ units: [...kept] })),
    discover: vi.fn<UniOverVacuumPlugin['discover']>().mockResolvedValue({ units: [FOUND] }),
    connect: vi.fn<UniOverVacuumPlugin['connect']>(connected),
    connectByProject: vi.fn<Required<UniOverVacuumPlugin>['connectByProject']>(connected),
    state: vi.fn<UniOverVacuumPlugin['state']>().mockResolvedValue({ controls: robotControls() }),
    command: vi
      .fn<UniOverVacuumPlugin['command']>()
      .mockResolvedValue({ controls: robotControls() }),
    accountHash: vi.fn<Required<UniOverVacuumPlugin>['accountHash']>(async ({ id }) => ({
      hash: `h-${id}`,
    })),
    forget: vi.fn<UniOverVacuumPlugin['forget']>(async ({ id }) => {
      kept.splice(0, kept.length, ...kept.filter((unit) => unit.id !== id));
      return {};
    }),
  };
  return {
    ...plugin,
    /** `without`: the methods that this version of the app does not have. */
    install: (...without: (keyof typeof plugin)[]) => {
      const has = Object.entries(plugin).filter(([name]) => !without.some((no) => no === name));
      (window as { Capacitor?: unknown }).Capacitor = {
        Plugins: { UniOverVacuum: Object.fromEntries(has) },
      };
    },
    remove: () => delete (window as { Capacitor?: unknown }).Capacitor,
  };
}

export type FakeVacuumPlugin = ReturnType<typeof createFakeVacuumPlugin>;
