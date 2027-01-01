import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../core/session/session-state';
import { familyModule, familyTime } from '../../shared/usage/usage-week-test-kit';
import { MyUsageSection } from './my-usage-section';
import { PeopleApi } from './people-api';
import { moduleUsage, personTime } from './usage-test-kit';

const today = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

describe('MyUsageSection', () => {
  const api = { myUsage: vi.fn() };
  const usage = () => ({
    ...personTime(
      moduleUsage('tv', {
        minutesUsedToday: 40,
        minutesLeftToday: 20,
        minutesLast7Days: 90,
        minutesLast30Days: 90,
        limits: [{ day: 'monday', minutes: 60 }],
        days: [{ day: today(), minutes: 40 }],
      }),
      moduleUsage('pc', { measured: false }),
    ),
    devices: [{ module: 'module:tv', name: 'Sala', lastUsedAt: '2026-12-07T15:00:00Z' }],
    measured: ['time.module:tv', 'devices', 'something-new'],
    managedBy: [
      { id: '1', displayName: 'Dono', role: 'owner' },
      { id: '9', displayName: 'Ana', role: 'people-manager' },
    ],
  });

  beforeEach(() => {
    api.myUsage.mockReset().mockResolvedValue(usage());
    TestBed.configureTestingModule({ providers: [{ provide: PeopleApi, useValue: api }] });
    TestBed.inject(SessionState).setToken('t', 600);
  });

  afterEach(() => localStorage.clear());

  async function render() {
    const fixture = TestBed.createComponent(MyUsageSection);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    expect(api.myUsage).not.toHaveBeenCalled();
    const fold = el.querySelector('details')!;
    fold.open = true;
    fold.dispatchEvent(new Event('toggle'));
    await fixture.whenStable();
    const press = async (text: string) => {
      Array.from(el.querySelectorAll('button'))
        .find((b) => b.textContent?.trim() === text)!
        .click();
      await fixture.whenStable();
    };
    return { el, press };
  }

  it('says the limits, how much is left, what is measured and who administers the account', async () => {
    const { el } = await render();
    expect(el.querySelector('.limits')?.textContent).toContain('Seg: 1 h. Ter a dom: sem limite');
    expect(el.querySelector('.limits')?.textContent).toContain('Restam 20 min hoje');
    expect(el.textContent).toContain('vê isto: Dono e Ana.');
    expect(el.textContent).toContain(
      'tempo na TV, TVs e PCs que você usou e outros números de uso',
    );
    expect(el.textContent).not.toContain('something-new');
  });

  it('writes each time beside its bar, by period and by day', async () => {
    const { el, press } = await render();
    const lines = () =>
      Array.from(el.querySelectorAll('app-usage-view .line')).map((line) =>
        line.textContent?.replace(/\s+/g, ' ').trim(),
      );
    expect(lines().slice(0, 2)).toEqual(['TV40 min', 'PCainda não contado']);
    expect(el.querySelector('app-usage-view details')).toBeNull();
    await press('7 Dias');
    expect(lines()[0]).toBe('TV1 h 30 min');
    expect(el.querySelector('app-usage-view details .line strong')?.textContent).toBe('TV 40 min');
    expect(el.querySelector('.devices')?.textContent).toContain('Sala (TV)');
  });

  const family = (id: string, name: string, holderName: string, minutes: number) => ({
    id,
    name,
    holderId: `h${id}`,
    holderName,
    usage: familyTime(
      familyModule('tv', { minutesUsedToday: minutes, days: [{ day: today(), minutes }] }),
      familyModule('pc', { measured: false }),
    ),
  });

  it('the member sees who sees what, with the same numbers', async () => {
    api.myUsage.mockResolvedValue({
      ...usage(),
      families: [family('1', 'Família do Irmão', 'Irmão', 25), family('2', 'Casa', 'Avó', 70)],
    });
    const { el } = await render();
    const groups = [...el.querySelectorAll('app-my-family-usage section')].map((group) =>
      group.textContent?.replace(/\s+/g, ' ').trim(),
    );
    expect(groups).toHaveLength(2);
    expect(groups[0]).toContain('Família do Irmão');
    expect(groups[0]).toContain('Hoje 25 min');
    expect(groups[0]).toMatch(/Irmão vê este tempo e o que você fez nas coisas dessa família\.$/);
    expect(groups[0]).not.toContain('PC');
    expect(groups[1]).toContain('Hoje 1 h 10 min');
    expect(groups[1]).toContain('Avó vê este tempo');
  });

  it.each([
    ['an empty list', []],
    ['an API of before', undefined],
  ])('with no family, Perfil is as before: %s', async (_, families) => {
    api.myUsage.mockResolvedValue({ ...usage(), families });
    const { el } = await render();
    expect(el.querySelector('.limits')).not.toBeNull();
    expect(el.querySelector('app-my-family-usage')).toBeNull();
    expect(el.querySelector('app-usage-week')).toBeNull();
  });

  it('tells no connection from an error, and tries again', async () => {
    api.myUsage
      .mockRejectedValueOnce(new HttpErrorResponse({ status: 0 }))
      .mockRejectedValueOnce(new HttpErrorResponse({ status: 500 }));
    const { el, press } = await render();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Sem conexão');
    await press('Tentar de Novo');
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Não foi possível');
    await press('Tentar de Novo');
    expect(el.querySelector('.limits')).not.toBeNull();
  });
});
