import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { ApiProblem, networkProblem } from '../../core/auth/api-problem';
import { AuthApi } from '../../core/auth/auth-api';
import { SessionState } from '../../core/session/session-state';
import { AuditApi } from './audit-api';
import { AuditDownload } from './audit-download';
import { AuditItem, AuditSources, EMPTY_QUERY } from './audit-model';
import { AuditPage } from './audit.page';

@Component({ template: '' })
class Blank {}

const SOURCES: AuditSources = {
  outcomes: ['success', 'failure', 'denied'],
  sources: [
    { module: 'devices', retentionDays: 180, actions: ['pairing_approved'], permanentActions: [] },
    {
      module: 'identity',
      retentionDays: 180,
      actions: ['login_succeeded', 'login_failed'],
      permanentActions: [],
    },
    {
      module: 'tv',
      retentionDays: 30,
      actions: ['tv.key', 'tv.power-off'],
      permanentActions: ['tv.remove'],
    },
  ],
};

const SAFARI_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';

function entry(n: number, overrides: Partial<AuditItem> = {}): AuditItem {
  return {
    id: `id-${n}`,
    module: 'identity',
    action: 'login_succeeded',
    outcome: 'success',
    occurredAt: new Date(2026, 9, 21, 14, 59 - n).toISOString(),
    actor: { id: 'eu', displayName: 'Dono da Casa' },
    target: null,
    targetAccount: null,
    detail: null,
    ip: '203.0.113.7',
    userAgent: SAFARI_IPHONE,
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function problem(status: number): ApiProblem {
  return new ApiProblem(status, 'x', `HTTP ${status}`);
}

describe('AuditPage export cases', () => {
  const api = { sources: vi.fn(), list: vi.fn(), export: vi.fn(), guests: vi.fn() };
  const authApi = { me: vi.fn() };
  const download = { save: vi.fn() };

  beforeEach(() => {
    localStorage.clear();
    for (const fn of [...Object.values(api), ...Object.values(authApi), download.save]) {
      fn.mockReset();
    }
    api.sources.mockResolvedValue(SOURCES);
    api.list.mockResolvedValue({ items: [entry(1), entry(2)], nextCursor: null });
    api.guests.mockResolvedValue([{ id: 'g1', name: 'Bruno' }]);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: '', component: Blank }]),
        { provide: AuditApi, useValue: api },
        { provide: AuthApi, useValue: authApi },
        { provide: AuditDownload, useValue: download },
      ],
    });
  });

  afterEach(() => localStorage.clear());

  function signIn(role: 'owner' | 'guest' | null = 'owner') {
    const session = TestBed.inject(SessionState);
    if (role) {
      session.setToken('t', 600);
      session.setUser({
        id: 'eu',
        email: 'dono@exemplo.com',
        displayName: 'Dono da Casa',
        role,
        permissions: [],
      });
    }
    return session;
  }

  async function settle(fixture: ComponentFixture<AuditPage>) {
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  async function render() {
    const fixture = TestBed.createComponent(AuditPage);
    await settle(fixture);
    const el = fixture.nativeElement as HTMLElement;
    const text = () => el.textContent?.replace(/\s+/g, ' ') ?? '';
    const rows = () => Array.from(el.querySelectorAll<HTMLButtonElement>('button.entry'));
    const button = (label: string) =>
      Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find(
        (candidate) => candidate.textContent?.trim() === label,
      )!;
    const chips = () =>
      Array.from(el.querySelectorAll<HTMLButtonElement>('.applied-chip')).map((chip) =>
        chip.textContent?.trim(),
      );
    const filtersButton = () =>
      el.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
    return { fixture, el, text, rows, button, chips, filtersButton };
  }

  async function applyOutcome(t: Awaited<ReturnType<typeof render>>, label: string) {
    t.filtersButton().click();
    t.fixture.detectChanges();
    await settle(t.fixture);
    const choice = Array.from(t.el.querySelectorAll<HTMLLabelElement>('label.choice')).find(
      (candidate) => candidate.textContent?.trim() === label,
    )!;
    choice.querySelector('input')!.click();
    t.fixture.detectChanges();
    t.el.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await settle(t.fixture);
  }

  it('downloads the CSV of the same filters under the name the server suggests, and says it was registered', async () => {
    signIn();
    api.export.mockResolvedValue({
      blob: new Blob(['a;b']),
      truncated: false,
      filename: 'auditoria-20261021-1500.csv',
    });
    const t = await render();
    await applyOutcome(t, 'Erro');

    t.button('Exportar CSV').click();
    await settle(t.fixture);

    expect(api.export).toHaveBeenCalledExactlyOnceWith({ ...EMPTY_QUERY, outcome: 'failure' });
    expect(download.save).toHaveBeenCalledTimes(1);
    expect(download.save.mock.calls[0][1]).toBe('auditoria-20261021-1500.csv');
    expect(t.text()).toContain(
      'Arquivo baixado. Esta exportação ficou registrada em Atividades.',
    );
  });

  it('uses a name of its own when the server sends none', async () => {
    signIn();
    api.export.mockResolvedValue({ blob: new Blob(['x']), truncated: false, filename: null });
    const t = await render();
    t.button('Exportar CSV').click();
    await settle(t.fixture);
    expect(download.save.mock.calls[0][1]).toMatch(/^auditoria-\d{8}-\d{4}\.csv$/);
  });

  it('warns when the server cut the file, and still downloads what came', async () => {
    signIn();
    api.export.mockResolvedValue({ blob: new Blob(['x']), truncated: true, filename: null });
    const t = await render();
    t.button('Exportar CSV').click();
    await settle(t.fixture);
    expect(download.save).toHaveBeenCalledTimes(1);
    expect(t.text()).toContain('O arquivo traz só os registros mais recentes');
    expect(t.el.querySelector('.ui-notice.warn')).not.toBeNull();
  });

  it('tells apart the filters the server refused, the lost connection and any other failure', async () => {
    signIn();
    const t = await render();
    for (const [error, expected] of [
      [problem(400), 'Esses filtros não foram aceitos'],
      [networkProblem(), 'Sem conexão'],
      [problem(429), 'Muitas tentativas seguidas'],
      [problem(500), 'Não foi possível exportar agora'],
    ] as const) {
      api.export.mockRejectedValueOnce(error);
      t.button('Exportar CSV').click();
      await settle(t.fixture);
      expect(t.text()).toContain(expected);
      expect(t.el.querySelector('.ui-notice.bad')?.getAttribute('role')).toBe('alert');
    }
    expect(download.save).not.toHaveBeenCalled();
  });

  it('does not start a second export while one is running', async () => {
    signIn();
    const file = deferred<{ blob: Blob; truncated: boolean; filename: string | null }>();
    api.export.mockReturnValue(file.promise);
    const t = await render();
    t.button('Exportar CSV').click();
    t.fixture.detectChanges();
    expect(t.button('Exportando…').disabled).toBe(true);
    file.resolve({ blob: new Blob(['x']), truncated: false, filename: null });
    await settle(t.fixture);
    expect(api.export).toHaveBeenCalledTimes(1);
  });

  it('also leaves, to the Início, when the export is refused with 403 because the role changed', async () => {
    signIn();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl');
    api.export.mockRejectedValueOnce(problem(403));
    authApi.me.mockResolvedValue({
      id: 'eu',
      email: 'dono@exemplo.com',
      displayName: 'Dono da Casa',
      role: 'guest',
      permissions: ['module:tv'],
    });
    const t = await render();
    t.button('Exportar CSV').click();
    await settle(t.fixture);
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith('/', { replaceUrl: true }));
  });
});
