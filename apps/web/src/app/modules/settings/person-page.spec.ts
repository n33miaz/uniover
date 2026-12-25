import { HttpErrorResponse } from '@angular/common/http';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { AuditApi } from './audit-api';
import { PeopleApi } from './people-api';
import { PersonPage } from './person-page';
import { moduleUsage, personTime } from './usage-test-kit';

const PERSON = {
  id: 'g1',
  displayName: 'Bia',
  email: 'bia@exemplo.com',
  createdAt: '2026-10-19T15:00:00Z',
  disabledAt: null,
  pausedAt: null,
  permissions: ['module:tv'],
  managesPeople: false,
};
const item = (id: string, over: object = {}) => ({
  id,
  module: 'identity',
  action: 'login_succeeded',
  outcome: 'success',
  occurredAt: '2026-12-07T15:00:00Z',
  actor: { id: 'g1', displayName: 'Bia' },
  target: null,
  targetAccount: null,
  detail: null,
  ip: null,
  userAgent: null,
  ...over,
});

describe('PersonPage', () => {
  const auth = { refresh: vi.fn(), me: vi.fn(), guests: vi.fn() };
  const api = { time: vi.fn(), setPeopleManager: vi.fn() };
  const audit = { list: vi.fn() };

  beforeEach(() => {
    for (const fn of [...Object.values(auth), ...Object.values(api), audit.list]) fn.mockReset();
    auth.refresh.mockResolvedValue({ accessToken: 't', expiresIn: 600 });
    auth.me.mockResolvedValue({ id: '1', email: 'a@b.c', displayName: 'Dono', role: 'owner' });
    auth.guests.mockResolvedValue([PERSON]);
    api.time.mockResolvedValue(personTime(moduleUsage('tv'), moduleUsage('pc')));
    api.setPeopleManager.mockResolvedValue(undefined);
    audit.list.mockResolvedValue({ items: [item('a1')], nextCursor: null });
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AuthApi, useValue: auth },
        { provide: PeopleApi, useValue: api },
        { provide: AuditApi, useValue: audit },
      ],
    });
  });

  afterEach(() => localStorage.clear());

  /** The list of people, the time and the trail come one after the other. */
  async function settle(fixture: ComponentFixture<PersonPage>) {
    for (let turn = 0; turn < 3; turn++) {
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve));
    }
    await fixture.whenStable();
  }

  async function render(id = 'g1') {
    await TestBed.inject(AuthService).init();
    const fixture = TestBed.createComponent(PersonPage);
    fixture.componentRef.setInput('personId', id);
    await settle(fixture);
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }
  const asManager = () =>
    auth.me.mockResolvedValue({
      id: '9',
      email: 'a@b.c',
      displayName: 'Ana',
      role: 'guest',
      manages: ['people'],
      permissions: ['module:tv'],
    });
  const problem = (status: number, kind = '') =>
    new HttpErrorResponse({ status, error: { type: `https://uniover.app/problems/${kind}` } });

  it('shows the limits of the modules the person uses, the use and what they did', async () => {
    const { el } = await render();
    expect(el.querySelector('h2')?.textContent).toBe('Bia');
    expect(el.querySelectorAll('app-person-time-card')).toHaveLength(1);
    expect(el.querySelector('app-usage-view')).not.toBeNull();
    expect(audit.list).toHaveBeenCalledWith(expect.objectContaining({ person: 'g1' }), null);
    expect(el.querySelector('app-person-trail')?.textContent).toContain('Entrou na conta');
  });

  it('makes the person an administrator with one switch', async () => {
    const { fixture, el } = await render();
    const field = el.querySelector<HTMLInputElement>('#people-manager')!;
    expect(field.checked).toBe(false);
    field.click();
    await settle(fixture);
    expect(api.setPeopleManager).toHaveBeenCalledWith('g1', true);
    expect(el.querySelector('.who')?.textContent).toContain('Admin');
    expect(el.textContent).toContain('Bia agora administra pessoas.');
  });

  it('puts the switch back when the confirmation is not given', async () => {
    api.setPeopleManager.mockRejectedValue(problem(403, 'step-up-required'));
    const { fixture, el } = await render();
    const field = el.querySelector<HTMLInputElement>('#people-manager')!;
    field.click();
    await settle(fixture);
    expect(field.checked).toBe(false);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Faltou confirmar');
  });

  it('does not offer the switch to who administers people without being the owner', async () => {
    asManager();
    const { el } = await render();
    expect(el.querySelector('h2')?.textContent).toBe('Bia');
    expect(el.querySelector('#people-manager')).toBeNull();
  });

  it.each([
    ['a person that is not in the list', () => auth.guests.mockResolvedValue([])],
    [
      'a person the server protects',
      () => api.time.mockRejectedValue(problem(403, 'person-protected')),
    ],
  ])('says calmly that it cannot show %s', async (_, prepare) => {
    prepare();
    const { el } = await render();
    expect(el.textContent).toContain('não está na lista das que você administra');
    expect(audit.list).not.toHaveBeenCalled();
  });

  it('tells no connection from an error, and tries again', async () => {
    api.time.mockRejectedValueOnce(problem(0));
    const { fixture, el } = await render();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Sem conexão');
    api.time.mockRejectedValueOnce(problem(500));
    el.querySelector<HTMLButtonElement>('.failed button')!.click();
    await settle(fixture);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Não foi possível');
    el.querySelector<HTMLButtonElement>('.failed button')!.click();
    await settle(fixture);
    expect(el.querySelector('app-usage-view')).not.toBeNull();
  });

  it('follows the trail page by page, says who acted when it was not the person, and survives an error', async () => {
    audit.list
      .mockResolvedValueOnce({
        items: [
          item('a1', {
            action: 'usage_extra_given',
            actor: { id: '1', displayName: 'Dono' },
            targetAccount: { id: 'g1', displayName: 'Bia' },
          }),
        ],
        nextCursor: 'c1',
      })
      .mockRejectedValueOnce(problem(500))
      .mockResolvedValueOnce({ items: [item('a2')], nextCursor: null });
    const { fixture, el } = await render();
    const trail = el.querySelector('app-person-trail')!;
    expect(trail.querySelector('.ui-row-title')?.textContent).toBe('Mais tempo no dia');
    expect(trail.querySelector('.ui-row-sub')?.textContent).toMatch(/^Dono · /);
    for (let press = 0; press < 2; press++) {
      trail.querySelector('button')!.click();
      await settle(fixture);
    }
    expect(audit.list).toHaveBeenLastCalledWith(expect.anything(), 'c1');
    expect(trail.querySelectorAll('.ui-row')).toHaveLength(2);
    expect(trail.querySelector('button')).toBeNull();
  });
});
