import type { BrowserContext, Route } from '@playwright/test';
import type { ClimateUnit } from '../src/app/modules/climate/climate-types';

const PROBLEM_BASE = 'https://uniover.app/problems/';

export interface ClimateMock {
  /** With the module off every route answers 404. */
  on: boolean;
  connection: 'none' | 'ok' | 'refused' | 'busy';
  units: ClimateUnit[];
  /** The next command is refused with this problem. */
  failNext: { readonly status: number; readonly kind: string } | null;
  /** Every request, in order: method, path after `/climate/` and body. */
  readonly requests: { method: string; path: string; body: unknown }[];
}

/** Two made-up units: one that does everything and one that only cools and has two winds. */
function syntheticUnits(): ClimateUnit[] {
  const readAt = new Date().toISOString();
  return [
    {
      id: 'u-1',
      name: 'Sala',
      online: true,
      state: {
        power: true,
        mode: 'cool',
        target: 22,
        current: 27,
        fan: 'low',
        offInMinutes: null,
        readAt,
      },
      can: {
        modes: ['cool', 'heat', 'dry', 'fan', 'auto'],
        fan: ['auto', 'low', 'medium', 'high'],
        min: 16,
        max: 30,
        step: 1,
        offTimer: true,
      },
    },
    {
      id: 'u-2',
      name: 'Quarto',
      online: true,
      state: {
        power: true,
        mode: 'dry',
        target: 26,
        current: null,
        fan: 'high',
        offInMinutes: null,
        readAt,
      },
      can: {
        modes: ['cool', 'dry'],
        fan: ['low', 'high'],
        min: 18,
        max: 30,
        step: 1,
        offTimer: false,
      },
    },
  ];
}

/** The first unit accepts no temperature in these modes, and then answers without limits. */
const NO_TARGET = { id: 'u-1', modes: ['dry', 'fan'] };

/** The API of the air conditioners, with the contract the screen uses: every command answers with the unit read again. */
export async function mockClimateApi(context: BrowserContext): Promise<ClimateMock> {
  const mock: ClimateMock = {
    on: true,
    connection: 'ok',
    units: syntheticUnits(),
    failNext: null,
    requests: [],
  };
  const json = (route: Route, body: unknown) => route.fulfill({ status: 200, json: body });
  const problem = (route: Route, status: number, kind: string) =>
    route.fulfill({
      status,
      contentType: 'application/problem+json',
      body: JSON.stringify({ type: PROBLEM_BASE + kind, title: kind, status }),
    });

  await context.route('**/api/v1/climate/**', async (route) => {
    const request = route.request();
    const method = request.method();
    const path = new URL(request.url()).pathname.replace('/api/v1/climate/', '');
    const body: unknown = request.postDataJSON();
    mock.requests.push({ method, path, body });
    if (!mock.on) return route.fulfill({ status: 404 });
    if (path === 'units') return json(route, { connection: mock.connection, units: mock.units });
    if (path === 'connection') {
      mock.connection = method === 'PUT' ? 'ok' : 'none';
      return route.fulfill({ status: 204 });
    }
    if (mock.failNext) {
      const { status, kind } = mock.failNext;
      mock.failNext = null;
      return problem(route, status, kind);
    }
    const [, id, action] = path.split('/');
    const index = mock.units.findIndex((unit) => unit.id === id);
    if (index < 0) return route.fulfill({ status: 404 });
    const change =
      action === 'state'
        ? (body as Partial<ClimateUnit['state']>)
        : { offInMinutes: method === 'PUT' ? (body as { minutes: number }).minutes : null };
    const unit = mock.units[index];
    const mode = 'mode' in change && change.mode;
    const limits =
      id !== NO_TARGET.id || !mode
        ? {}
        : NO_TARGET.modes.includes(mode)
          ? { min: null, max: null, step: null }
          : { min: 16, max: 30, step: 1 };
    mock.units[index] = {
      ...unit,
      can: { ...unit.can, ...limits } as ClimateUnit['can'],
      state: { ...unit.state, ...change, readAt: new Date().toISOString() },
    };
    return json(route, mock.units[index]);
  });
  return mock;
}
