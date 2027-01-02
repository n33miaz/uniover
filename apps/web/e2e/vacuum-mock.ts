import type { BrowserContext, Page } from '@playwright/test';
import type { UniOverVacuumControl } from '../src/app/core/native/native-plugins';
import { ROBOT, robotControls } from '../src/app/modules/vacuum/vacuum-test-kit';

export {
  CLEANING,
  HOLDER,
  PC,
  RECEIVED,
  ROBOT,
  robotControls,
} from '../src/app/modules/vacuum/vacuum-test-kit';

type Values = Parameters<typeof robotControls>[0];

export const KNOWN = { id: 'f1', family: 'tuya', name: 'Smart 700', version: '3.3', known: true };
export const UNKNOWN = { id: 'f2', family: 'tuya', name: null, version: '3.5', known: false };
export const ROOM = { id: 'n1', family: 'tuya', name: 'Smart 700' };
export const OTHER = { id: 'n2', family: 'tuya', name: 'Smart 900' };

export interface FakeRobots {
  /** The robots the phone has connected, and the state of each one. */
  readonly units?: readonly (typeof ROOM)[];
  readonly state?: Values;
  /** What a search answers, at once; `null` never ends it. */
  readonly found?: readonly object[] | null;
  /** The code each method rejects with. */
  readonly fails?: Readonly<Record<string, string>>;
}

/** What the page asked of the plugin: the method and its options. */
export const calls = (page: Page) =>
  page.evaluate(() => (window as unknown as { vacuumCalls: [string, object?][] }).vacuumCalls);

/** The next answers of the plugin end with this code; `null` puts it right again. */
export const failWith = (page: Page, method: string, code: string | null) =>
  page.evaluate(
    ([name, value]) => {
      const { vacuumFails } = window as unknown as { vacuumFails: Record<string, string | null> };
      vacuumFails[name] = value;
    },
    [method, code] as const,
  );

/** The plugin of the app, in the page: a made-up robot that obeys at once. */
export async function installFakeVacuum(context: BrowserContext, robots: FakeRobots = {}) {
  await context.addInitScript(
    ({ units, controls, found, fails }) => {
      const kept = [...units];
      const states = new Map(kept.map(({ id }) => [id, controls]));
      const calls: unknown[] = [];
      const failing: Record<string, string | null> = { ...fails };
      const set = (list: UniOverVacuumControl[], id: string, value: unknown) =>
        list.map((control) => (control.id === id ? { ...control, value } : control)) as typeof list;
      const connect = async () => {
        const unit = { id: 'n1', family: 'tuya', name: 'Smart 700' };
        if (!kept.some(({ id }) => id === unit.id)) kept.push(unit);
        states.set(unit.id, controls);
        return { unit };
      };
      const methods: Record<string, (options: never) => Promise<unknown>> = {
        info: async () => ({ version: 1, needsPermission: false }),
        list: async () => ({ units: [...kept] }),
        discover: () => (found ? Promise.resolve({ units: found }) : new Promise(() => undefined)),
        connect,
        connectByProject: connect,
        state: async ({ id }: { id: string }) => ({ controls: states.get(id) }),
        command: async ({
          id,
          control,
          value,
        }: {
          id: string;
          control: string;
          value: unknown;
        }) => {
          let next = states.get(id)!;
          if (control === 'dock') next = set(set(next, 'cleaning', false), 'state', 'returning');
          else if (value !== undefined) next = set(next, control, value);
          if (control === 'cleaning') next = set(next, 'state', value ? 'cleaning' : 'paused');
          states.set(id, next);
          return { controls: next };
        },
        forget: async ({ id }: { id: string }) => {
          kept.splice(0, kept.length, ...kept.filter((unit) => unit.id !== id));
        },
      };
      const UniOverVacuum = Object.fromEntries(
        Object.entries(methods).map(([name, method]) => [
          name,
          async (options: never) => {
            calls.push(options === undefined ? [name] : [name, options]);
            const code = failing[name];
            if (code) throw Object.assign(new Error(code), { code });
            return method(options);
          },
        ]),
      );
      Object.assign(window, {
        vacuumCalls: calls,
        vacuumFails: failing,
        Capacitor: { Plugins: { UniOverVacuum } },
      });
    },
    {
      units: robots.units ?? [],
      controls: robotControls(robots.state),
      found: robots.found === undefined ? [KNOWN, UNKNOWN] : robots.found,
      fails: robots.fails ?? {},
    },
  );
}

export interface FakePcWay {
  /** What the account has; a number is the status of a refused list. */
  robots: readonly object[] | number;
  controls: UniOverVacuumControl[];
  /** The code that the next readings and commands are refused with. */
  refuse: string | null;
  /** The access is over: the status of every reading and command. */
  ended: 403 | 404 | null;
  /** The next commands stay without an answer that says what happened. */
  uncertain: boolean;
  /** A reading that never ends. */
  silent: boolean;
  /** Each request, in order: `GET r1/state`. */
  readonly requests: string[];
}

/** The API of the robots of the account, with a made-up PC that obeys at once. */
export async function mockVacuumApi(
  context: BrowserContext,
  way: Partial<Omit<FakePcWay, 'requests'>> = {},
): Promise<FakePcWay> {
  const mock: FakePcWay = {
    robots: [ROBOT],
    controls: robotControls(),
    refuse: null,
    ended: null,
    uncertain: false,
    silent: false,
    ...way,
    requests: [],
  };
  await context.route('**/api/v1/vacuum/robots**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^.*\/vacuum\/robots\/?/, '');
    mock.requests.push(`${request.method()} ${path}`.trim());
    if (path === '')
      return typeof mock.robots === 'number'
        ? route.fulfill({ status: mock.robots })
        : route.fulfill({ json: { robots: mock.robots } });
    if (mock.ended)
      return route.fulfill({
        status: mock.ended,
        contentType: 'application/problem+json',
        body: JSON.stringify(
          mock.ended === 403 ? { type: 'https://uniover.app/problems/forbidden' } : {},
        ),
      });
    if (mock.refuse)
      return route.fulfill({
        status: 409,
        contentType: 'application/problem+json',
        body: JSON.stringify({
          type: 'https://uniover.app/problems/vacuum-refused',
          title: mock.refuse,
          code: mock.refuse,
        }),
      });
    if (path.endsWith('/state'))
      return mock.silent ? undefined : route.fulfill({ json: { controls: mock.controls } });
    if (mock.uncertain) return route.fulfill({ json: { outcome: 'uncertain' } });
    const { control, value } = request.postDataJSON() as { control: string; value?: unknown };
    const state = control === 'dock' ? 'returning' : value ? 'cleaning' : 'paused';
    mock.controls = mock.controls.map((one) => {
      if (one.id === control && value !== undefined)
        return { ...one, value } as UniOverVacuumControl;
      return one.id === 'state' && (control === 'dock' || control === 'cleaning')
        ? { ...one, value: state }
        : one;
    });
    return route.fulfill({ json: { outcome: 'done', controls: mock.controls } });
  });
  return mock;
}
