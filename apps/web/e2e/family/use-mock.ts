import type { BrowserContext, Route } from '@playwright/test';
import { json, problem } from '../auth/identity-replies';

type Answer = 'ok' | 'missing' | 'broken';

/** What the head of a family reads of a member. It starts as an API that does not have the routes. */
export interface UseMock {
  usage: Answer;
  activity: Answer;
  /** How many lines the trail has. */
  lines: number;
  /** An answer waits for this. */
  held: Promise<void> | null;
  /** The queries of the activities that arrived, in order. */
  readonly asked: string[];
}

const two = (value: number) => String(value).padStart(2, '0');
const dayBefore = (now: Date, days: number) => {
  const date = new Date(now);
  date.setDate(date.getDate() - days);
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
};

/** Minutes of each day, today first. The fourth day has no use. */
const TV = [75, 40, 130, 0, 95, 160, 20];
const PC = [30, 0, 45, 0, 10, 0, 60];

/** The use of a week as in the contract, with the day of `now` as today. */
export function weekUse(now: Date, pcMeasured = true) {
  const module = (name: string, minutes: number[], measured = true) => ({
    module: name,
    measured,
    minutesUsedToday: measured ? minutes[0] : 0,
    minutesLast7Days: minutes.reduce((sum, one) => sum + one, 0),
    minutesLast30Days: minutes.reduce((sum, one) => sum + one, 0),
    days: minutes.flatMap((one, ago) =>
      one && measured ? [{ day: dayBefore(now, ago), minutes: one }] : [],
    ),
  });
  return {
    timeZone: 'America/Sao_Paulo',
    lastActivityAt: now.toISOString(),
    modules: [module('module:tv', TV), module('module:pc', PC, pcMeasured)],
    devices: [],
  };
}

const ACTIONS = [
  ['tv', 'tv.key', 'VOLUME_UP/short'],
  ['devices', 'pc_lock', 'Mesa'],
  ['tv', 'tv.app.launch', 'com.exemplo.videos'],
  ['tv', 'tv.power-off', null],
] as const;

/** The two readings of a member, on top of `mockFamilyApi`. */
export async function mockUse(context: BrowserContext, now: Date): Promise<UseMock> {
  const mock: UseMock = { usage: 'missing', activity: 'missing', lines: 15, held: null, asked: [] };
  const answer = async (route: Route, kind: Answer, body: () => object) => {
    await mock.held;
    if (kind === 'missing') return problem(route, 404, 'not-found', 'Não encontrado.');
    if (kind === 'broken') return problem(route, 500, 'x', 'Erro.');
    return json(route, 200, body());
  };
  await context.route(/\/household\/members\/[^/]+\/usage$/, (route) =>
    answer(route, mock.usage, () => weekUse(now)),
  );
  await context.route(/\/household\/members\/[^/]+\/activity(\?.*)?$/, (route) => {
    const query = new URL(route.request().url()).searchParams;
    mock.asked.push(query.toString());
    const from = Number(query.get('cursor') ?? 0);
    const to = Math.min(mock.lines, from + Number(query.get('limit') ?? 50));
    return answer(route, mock.activity, () => ({
      items: Array.from({ length: to - from }, (_, at) => {
        const [module, action, target] = ACTIONS[(from + at) % ACTIONS.length];
        return {
          id: `00000000-0000-4000-8000-0000000002${two(from + at)}`,
          module,
          action,
          target,
          outcome: 'success',
          occurredAt: new Date(now.getTime() - (from + at) * 5 * 3_600_000).toISOString(),
          actor: null,
          targetAccount: null,
          detail: null,
          ip: null,
          userAgent: null,
        };
      }),
      nextCursor: to < mock.lines ? String(to) : null,
    }));
  });
  return mock;
}
