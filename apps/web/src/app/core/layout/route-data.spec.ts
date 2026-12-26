import { ActivatedRouteSnapshot, Route } from '@angular/router';
import { ownerOnlyGuard } from '../auth/role.guard';
import { ShellRouteData, collectShellData } from './route-data';

interface Level {
  readonly data?: ShellRouteData;
  readonly routeConfig?: Route | null;
}

/** A chain of snapshots from the root to the leaf, with only the fields the function reads. */
function chain(...levels: Level[]): ActivatedRouteSnapshot {
  return levels.reduceRight<ActivatedRouteSnapshot | null>(
    (firstChild, { data = {}, routeConfig = null }) =>
      ({ data, routeConfig, firstChild }) as unknown as ActivatedRouteSnapshot,
    null,
  )!;
}

describe('collectShellData', () => {
  const ownerRoute: Route = { canMatch: [ownerOnlyGuard] };

  it('gives only an unmarked screen for a route with no data and no config', () => {
    expect(collectShellData(chain({}))).toEqual({ ownerOnly: false });
  });

  it('keeps what the ancestors declare and the leaf does not', () => {
    const back = { link: '/ajustes', label: 'Voltar aos Ajustes' };
    const tabs = [] as const;

    const merged = collectShellData(
      chain({ data: { title: 'Ajustes', settings: true } }, {}, { data: { back, tabs } }),
    );

    expect(merged).toEqual({ title: 'Ajustes', settings: true, back, tabs, ownerOnly: false });
  });

  it('lets the more specific route win, even with an empty or false value', () => {
    const merged = collectShellData(
      chain({ data: { title: 'TV', settings: true } }, { data: { title: '', settings: false } }),
    );

    expect(merged.title).toBe('');
    expect(merged.settings).toBe(false);
  });

  it('marks the screen when any level is owner only, and keeps the mark down to the leaf', () => {
    expect(collectShellData(chain({ routeConfig: ownerRoute })).ownerOnly).toBe(true);
    expect(collectShellData(chain({ routeConfig: ownerRoute }, {})).ownerOnly).toBe(true);
    expect(collectShellData(chain({}, { routeConfig: ownerRoute })).ownerOnly).toBe(true);
  });

  it('does not mark a screen guarded by something else', () => {
    const merged = collectShellData(
      chain(
        { routeConfig: {} },
        { routeConfig: { canMatch: [] } },
        {
          routeConfig: { canMatch: [() => true] },
        },
      ),
    );

    expect(merged.ownerOnly).toBe(false);
  });

  it('takes the owner mark from the guard, never from the route data', () => {
    expect(collectShellData(chain({ data: { ownerOnly: true } })).ownerOnly).toBe(false);
    expect(
      collectShellData(chain({ routeConfig: ownerRoute }, { data: { ownerOnly: false } }))
        .ownerOnly,
    ).toBe(true);
  });

  it('does not change the data of the routes it reads', () => {
    const data: ShellRouteData = Object.freeze({ title: 'TV' });

    collectShellData(chain({ data }, { data: { title: 'Apps' } }));

    expect(data).toEqual({ title: 'TV' });
  });
});
