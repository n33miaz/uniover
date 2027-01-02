import type { BrowserContext, Route } from '@playwright/test';
import {
  withChange,
  type ClimateChange,
  type ClimateOffAnswer,
  type ClimateUnit,
} from '../src/app/modules/climate/climate-types';
import type { ClimateEnergyAnswer } from '../src/app/modules/climate/climate-energy-store';

const PROBLEM_BASE = 'https://uniover.app/problems/';

export interface ClimateMock {
  /** With the module off every route answers 404. */
  on: boolean;
  connection: 'none' | 'ok' | 'refused' | 'busy';
  units: ClimateUnit[];
  energy: ClimateEnergyAnswer;
  /** The next command is refused with this problem. */
  failNext: { readonly status: number; readonly kind: string } | null;
  /** The units that do not turn off with the others. */
  stubborn: string[];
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

/** What a unit answers when it is off: only turning it on and reading it still work. */
function turnedOff(unit: ClimateUnit): ClimateUnit {
  const { controls, ...rest } = withChange(unit, { power: false });
  return {
    ...rest,
    controls: controls?.map((control) =>
      control.id === 'power' || control.kind === 'info'
        ? control
        : { ...control, blocked: 'Ligue o ar' },
    ),
  };
}

/** The API of the air conditioners, with the contract the screen uses: every command answers with the unit read again. */
export async function mockClimateApi(context: BrowserContext): Promise<ClimateMock> {
  const mock: ClimateMock = {
    on: true,
    connection: 'ok',
    units: syntheticUnits(),
    energy: { price: null, permission: null, units: [] },
    failNext: null,
    stubborn: [],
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
    if (path === 'energy') return json(route, mock.energy);
    if (path === 'connection') {
      mock.connection = method === 'PUT' ? 'ok' : 'none';
      return route.fulfill({ status: 204 });
    }
    if (mock.failNext) {
      const { status, kind } = mock.failNext;
      mock.failNext = null;
      return problem(route, status, kind);
    }
    if (path === 'energy/price') {
      mock.energy = { ...mock.energy, ...(body as { price: number | null }) };
      return route.fulfill({ status: 204 });
    }
    if (path === 'units/off') {
      const units: ClimateOffAnswer['units'] = mock.units.map(({ id, online, state }) => {
        if (!online) return { id, result: 'offline' };
        if (!state.power) return { id, result: 'already' };
        return { id, result: mock.stubborn.includes(id) ? 'failed' : 'off' };
      });
      const off = new Set(units.filter(({ result }) => result === 'off').map(({ id }) => id));
      mock.units = mock.units.map((unit) => (off.has(unit.id) ? turnedOff(unit) : unit));
      return json(route, { units } satisfies ClimateOffAnswer);
    }
    const [, id, action] = path.split('/');
    const index = mock.units.findIndex((unit) => unit.id === id);
    if (index < 0) return route.fulfill({ status: 404 });
    const change =
      action === 'state'
        ? (body as Partial<ClimateUnit['state']>)
        : { offInMinutes: method === 'PUT' ? (body as { minutes: number }).minutes : null };
    const unit = mock.units[index];
    if ('set' in change) {
      mock.units[index] = withChange(
        { ...unit, state: { ...unit.state, readAt: new Date().toISOString() } },
        change.set as ClimateChange,
      );
      return json(route, mock.units[index]);
    }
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
