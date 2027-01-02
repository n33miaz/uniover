import type { BrowserContext } from '@playwright/test';
import type { IdentityMock } from '../auth/identity-mock';
import type { TvMock } from '../tv/tv-mock';
import { TV_LIST_URL } from '../tv-list-url';

/** The only TV of the list. */
export const HOME_TV_ID = 'sala';

export interface HomePc {
  available: boolean;
  online: boolean;
  agentId?: string;
  name?: string;
  capabilities?: readonly string[];
  /** The PCs of the person, as `GET /pc/status` lists them. */
  pcs?: readonly {
    agentId: string;
    name: string;
    online: boolean;
    current: boolean;
    shared?: boolean;
    scopes?: readonly string[];
  }[];
}

/**
 * The devices behind the icon of the home: the list has one TV, which follows `tv.state` (none with `agentLinked: false`), and
 * the account has the PC given, which the test may change.
 */
export async function mockHomeDevices(
  context: BrowserContext,
  identity: IdentityMock,
  tv: TvMock,
  pc: HomePc = { available: false, online: false },
): Promise<HomePc> {
  await context.route(TV_LIST_URL, async (route) => {
    if (route.request().method() !== 'GET' || identity.offline) return route.fallback();
    tv.requests.push({ method: 'GET', path: '/tvs', body: null, tvId: null });
    if (tv.stateGate) await tv.stateGate;
    const { agentOnline, agentLinked } = tv.state;
    const items = [{ id: HOME_TV_ID, name: 'Sala', isDefault: true, online: agentOnline }];
    return route.fulfill({ json: { items: agentLinked === false ? [] : items } });
  });
  await context.route('**/api/v1/pc/status*', (route) =>
    identity.offline ? route.fallback() : route.fulfill({ json: { ...pc, apps: [] } }),
  );
  return pc;
}
