import { provideHttpClient, withInterceptors, HttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { authInterceptor } from '../auth/auth.interceptor';
import { AuthApi } from '../auth/auth-api';
import { SessionNotice } from '../session/session-notice';
import { SessionState } from '../session/session-state';
import { USAGE_TIME_OPTIONS, UsageTime } from './usage-time';

const NOW = new Date('2026-12-07T15:00:00Z');
const LATER = '2026-12-07T21:00:00Z';
const USAGE = '/api/v1/identity/me/usage';

const module = (over: Record<string, unknown> = {}) => ({
  module: 'module:tv',
  measured: true,
  open: true,
  reason: null,
  opensAt: null,
  closesAt: null,
  warning: false,
  limits: [],
  ...over,
});
const LIMITED = { limits: [{ day: 'monday', minutes: 60 }] };

describe('UsageTime', () => {
  let http: HttpTestingController;
  const api = { refresh: vi.fn(), me: vi.fn() };

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    localStorage.clear();
    api.me
      .mockReset()
      .mockResolvedValue({ id: '2', email: 'a@b.c', displayName: 'A', role: 'guest' });
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        { provide: AuthApi, useValue: api },
        { provide: USAGE_TIME_OPTIONS, useValue: { pollMs: 60_000, settleMs: 1_000 } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  const signIn = (role = 'guest', id = '2') => {
    const session = TestBed.inject(SessionState);
    session.setToken('t', 6000);
    session.setUser({ id, email: 'a@b.c', displayName: 'A', role });
  };
  const usage = () => TestBed.inject(UsageTime);
  const flush = async () => {
    TestBed.inject(ApplicationRef).tick();
    await vi.advanceTimersByTimeAsync(0);
  };
  const enter = async (at: 'tv' | 'pc' | null) => {
    usage().enter(at);
    await flush();
    http.expectNone(USAGE); // os pedidos do módulo vão antes
    await vi.advanceTimersByTimeAsync(1_000);
  };
  const answer = async (...modules: unknown[]) => {
    http.expectOne(USAGE).flush({ modules });
    await flush();
  };
  /** A request of a module that the API refuses because the time is over. */
  const refuse = async (extra: Record<string, unknown> = {}) => {
    const call = firstValueFrom(TestBed.inject(HttpClient).get('/api/v1/tv/state')).catch(
      (error: unknown) => error,
    );
    await flush();
    http.expectOne('/api/v1/tv/state').flush(
      {
        type: 'https://uniover.app/problems/usage-time',
        title: 'O tempo de hoje acabou.',
        code: 'usage_minutes_ended',
        module: 'module:tv',
        opensAt: LATER,
        ...extra,
      },
      { status: 403, statusText: 'Forbidden' },
    );
    await call;
    await flush();
  };

  it('asks nothing for the owner, who has no limit, nor outside the TV and the PC', async () => {
    signIn('owner', '1');
    await enter('tv');
    http.expectNone(USAGE);
    signIn('guest', '1');
    await enter(null);
    http.expectNone(USAGE);
  });

  it('closes the module the API refused, with when it opens again, without ending the session', async () => {
    signIn();
    await enter('tv');
    await answer(module());
    await refuse();
    expect(usage().closed()).toEqual({ module: 'tv', reason: 'minutes', opensAt: LATER });
    expect(TestBed.inject(SessionState).status()).toBe('authenticated');
    expect(api.me).not.toHaveBeenCalled();
  });

  it('tells a closed hour from the end of the minutes, and shows it only inside that module', async () => {
    signIn();
    await enter('tv');
    await answer(module());
    await refuse({ code: 'usage_outside_hours', opensAt: null });
    expect(usage().closed()).toEqual({ module: 'tv', reason: 'hours', opensAt: null });
    await enter('pc');
    expect(usage().closed()).toBeNull();
  });

  it('leaves any other refusal alone', async () => {
    signIn();
    await enter('tv');
    await answer(module());
    await refuse({ type: 'https://uniover.app/problems/forbidden' });
    expect(usage().closed()).toBeNull();
  });

  it('opens by itself at the hour the API said, after asking', async () => {
    signIn();
    await enter('tv');
    await answer(module());
    await refuse({ opensAt: '2026-12-07T15:00:30Z' });
    await vi.advanceTimersByTimeAsync(31_000);
    await answer(module());
    expect(usage().closed()).toBeNull();
  });

  it('finds the module closed on the way in, before any refusal', async () => {
    signIn();
    await enter('tv');
    await answer(module({ open: false, reason: 'hours', opensAt: LATER }));
    expect(usage().closed()).toEqual({ module: 'tv', reason: 'hours', opensAt: LATER });
  });

  it('does not show to an account the refusal of another', async () => {
    signIn();
    await enter('tv');
    await answer(module());
    await refuse();
    signIn('guest', '3');
    await flush();
    expect(usage().closed()).toBeNull();
  });

  it('keeps asking only while there is a limit', async () => {
    signIn();
    await enter('tv');
    await answer(module());
    await vi.advanceTimersByTimeAsync(180_000);
    http.expectNone(USAGE);

    await enter('pc');
    await answer(module({ module: 'module:pc', ...LIMITED }));
    await vi.advanceTimersByTimeAsync(60_000);
    await answer(module({ module: 'module:pc', ...LIMITED }));
    await enter(null);
    await vi.advanceTimersByTimeAsync(180_000);
    http.expectNone(USAGE);
  });

  it('stays quiet when the reading fails, and tries again later', async () => {
    signIn();
    await enter('tv');
    http.expectOne(USAGE).flush(null, { status: 500, statusText: 'x' });
    await flush();
    expect(usage().closed()).toBeNull();
    expect(usage().warning()).toBeNull();
    await vi.advanceTimersByTimeAsync(60_000);
    await answer(module());
  });

  it('warns in the notice of the app while the time is ending, only inside the module', async () => {
    signIn();
    const fixture = TestBed.createComponent(SessionNotice);
    const text = () => {
      fixture.detectChanges();
      return (fixture.nativeElement as HTMLElement).querySelector('[role="status"] .notice')
        ?.textContent;
    };
    await enter('tv');
    await answer(module({ ...LIMITED, warning: true, closesAt: '2026-12-07T15:04:00Z' }));
    const at = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' }).format(
      new Date('2026-12-07T15:04:00Z'),
    );
    expect(text()).toContain(`O tempo da TV acaba às ${at}.`);
    await enter(null);
    expect(text()).toBeUndefined();
  });
});
