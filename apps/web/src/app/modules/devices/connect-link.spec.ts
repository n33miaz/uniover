import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ApiProblem } from '../../core/auth/api-problem';
import { SessionState } from '../../core/session/session-state';
import {
  CONNECT_LINK_CONFIG,
  ConnectLink,
  LEAVE_TO,
  readLocalProgram,
  SESSION_KEY,
} from './connect-link';
import { DevicesApi } from './devices-api';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const LATER = '2026-12-01T13:00:00Z';
const STATE = 's'.repeat(32);
const PC = { id: 'pc-1', name: 'PC de casa' };

describe('readLocalProgram', () => {
  it.each([47831, 47838])('accepts port %i', (port) => {
    expect(readLocalProgram(`pc=${port}.${STATE}`)).toEqual({ port, state: STATE });
  });

  it.each([20, 64])('accepts a state of %i characters', (length) => {
    const state = '-_aZ9'.repeat(13).slice(0, length);

    expect(readLocalProgram(`pc=47831.${state}`)).toEqual({ port: 47831, state });
  });

  it.each([
    null,
    '',
    `pc=47830.${STATE}`,
    `pc=47839.${STATE}`,
    `pc=47831.${'s'.repeat(19)}`,
    `pc=47831.${'s'.repeat(65)}`,
    `pc=47831.${STATE}&x=1`,
    `x=1&pc=47831.${STATE}`,
    `pc=47831.${STATE}/link`,
  ])('ignores %j', (fragment) => {
    expect(readLocalProgram(fragment)).toBeNull();
  });
});

describe('ConnectLink', () => {
  const api = {
    openConnectSession: vi.fn(),
    connectTicket: vi.fn(),
    connectStatus: vi.fn(),
  };
  const user = signal<{ id: string } | null>(null);
  const leaveTo = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    localStorage.clear();
    user.set({ id: 'owner-1' });
    leaveTo.mockReset();
    let opened = 0;
    api.openConnectSession
      .mockReset()
      .mockImplementation(() => Promise.resolve({ id: `install-${++opened}`, expiresAt: LATER }));
    api.connectTicket.mockReset().mockResolvedValue({ ticket: 'a b&c' });
    api.connectStatus.mockReset().mockReturnValue(new Promise(() => undefined));
    TestBed.configureTestingModule({
      providers: [
        { provide: DevicesApi, useValue: api },
        { provide: SessionState, useValue: { user } },
        { provide: CONNECT_LINK_CONFIG, useValue: { waitSeconds: 7, retryMs: 100 } },
        { provide: LEAVE_TO, useValue: leaveTo },
      ],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  const link = () => TestBed.inject(ConnectLink);
  const stored = () => JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null') as unknown;
  const store = (session: object) => localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  const saved = { id: 'saved', userId: 'owner-1', expiresAt: LATER };

  describe('the stored installation', () => {
    it('is opened once and then reused', async () => {
      expect(await link().begin('owner-1')).toBe('install-1');
      expect(await link().begin('owner-1')).toBe('install-1');

      expect(api.openConnectSession).toHaveBeenCalledTimes(1);
      expect(stored()).toEqual({ id: 'install-1', userId: 'owner-1', expiresAt: LATER });
      expect(link().current('owner-1')).toBe('install-1');
    });

    it('is shared by calls made while it opens', async () => {
      const ids = await Promise.all([link().begin('owner-1'), link().begin('owner-1')]);

      expect(ids).toEqual(['install-1', 'install-1']);
      expect(api.openConnectSession).toHaveBeenCalledTimes(1);
    });

    it('can be opened again after a failure', async () => {
      api.openConnectSession.mockRejectedValueOnce(new Error('offline'));

      await expect(link().begin('owner-1')).rejects.toThrow('offline');

      expect(await link().begin('owner-1')).toBe('install-1');
    });

    it.each([
      ['has expired', { ...saved, expiresAt: '2026-12-01T12:00:00Z' }],
      ['belongs to another account', { ...saved, userId: 'owner-2' }],
    ])('is replaced when it %s', async (_, session) => {
      store(session);

      expect(link().current('owner-1')).toBeNull();
      expect(await link().begin('owner-1')).toBe('install-1');
    });

    it('stays visible after it finished, but a new one is opened', async () => {
      store({ ...saved, done: true });

      expect(link().current('owner-1')).toBe('saved');
      expect(await link().begin('owner-1')).toBe('install-1');
    });

    it('is not written for an account that is no longer open', async () => {
      user.set({ id: 'owner-2' });

      expect(await link().begin('owner-1')).toBe('install-1');

      expect(stored()).toBeNull();
      expect(link().current('owner-1')).toBeNull();
    });

    it.each(['{', '{"id":1,"userId":"owner-1"}'])('ignores the stored value %s', async (value) => {
      localStorage.setItem(SESSION_KEY, value);

      expect(link().current('owner-1')).toBeNull();
      expect(await link().begin('owner-1')).toBe('install-1');
    });

    it('is forgotten on start over', async () => {
      await link().begin('owner-1');

      link().startOver();

      expect(stored()).toBeNull();
      expect(link().current('owner-1')).toBeNull();
    });

    it('is kept in memory when the browser refuses storage', async () => {
      const refuse = () => {
        throw new DOMException('denied', 'SecurityError');
      };
      vi.stubGlobal('localStorage', {
        getItem: refuse,
        setItem: refuse,
        removeItem: refuse,
        clear: () => undefined,
      });

      expect(await link().begin('owner-1')).toBe('install-1');
      expect(link().current('owner-1')).toBe('install-1');

      link().startOver();

      expect(link().current('owner-1')).toBeNull();
    });
  });

  describe('handOver', () => {
    const program = { port: 47832, state: STATE };

    it('leaves to this computer with the state and the encoded ticket', async () => {
      const leaving = vi.fn();

      await link().handOver('owner-1', program, leaving);

      expect(api.connectTicket).toHaveBeenCalledWith('install-1');
      expect(leaving).toHaveBeenCalledBefore(leaveTo);
      expect(leaveTo).toHaveBeenCalledWith(
        `http://127.0.0.1:47832/link?state=${STATE}&ticket=a+b%26c`,
      );
    });

    it('opens another installation when the stored one is gone', async () => {
      store(saved);
      api.connectTicket.mockRejectedValueOnce(new HttpErrorResponse({ status: 404 }));

      await link().handOver('owner-1', program, vi.fn());

      expect(api.connectTicket.mock.calls).toEqual([['saved'], ['install-1']]);
      expect(leaveTo).toHaveBeenCalledTimes(1);
    });

    it('passes on any other refusal and keeps the installation', async () => {
      store(saved);
      api.connectTicket.mockRejectedValue(new ApiProblem(500, 'error', 'broken'));

      await expect(link().handOver('owner-1', program, vi.fn())).rejects.toThrow('broken');

      expect(api.connectTicket).toHaveBeenCalledTimes(1);
      expect(stored()).toEqual(saved);
      expect(leaveTo).not.toHaveBeenCalled();
    });

    it('does not leave when another account opened meanwhile', async () => {
      const leaving = vi.fn();
      api.connectTicket.mockImplementation(() => {
        user.set({ id: 'owner-2' });
        return Promise.resolve({ ticket: 'late' });
      });

      await link().handOver('owner-1', program, leaving);

      expect(leaving).not.toHaveBeenCalled();
      expect(leaveTo).not.toHaveBeenCalled();
    });
  });

  describe('watch', () => {
    const watcher = () => ({ connected: vi.fn(), ended: vi.fn() });
    const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

    beforeEach(() => store(saved));

    it('reports the computer and marks the installation as finished', async () => {
      api.connectStatus.mockResolvedValue({ status: 'connected', computer: PC });
      const watch = watcher();

      link().watch('saved', watch);
      await tick(1_000);

      expect(api.connectStatus).toHaveBeenCalledTimes(1);
      expect(api.connectStatus).toHaveBeenCalledWith('saved', 7, expect.any(AbortSignal));
      expect(watch.connected).toHaveBeenCalledWith(PC);
      expect(watch.ended).not.toHaveBeenCalled();
      expect(stored()).toEqual({ ...saved, done: true });
    });

    it('leaves the stored installation alone when another one connects', async () => {
      api.connectStatus.mockResolvedValue({ status: 'connected', computer: PC });

      link().watch('older', watcher());
      await tick();

      expect(stored()).toEqual(saved);
    });

    it('ends when the installation expired', async () => {
      api.connectStatus.mockResolvedValue({ status: 'expired' });
      const watch = watcher();

      link().watch('saved', watch);
      await tick(1_000);

      expect(watch.ended).toHaveBeenCalledTimes(1);
      expect(api.connectStatus).toHaveBeenCalledTimes(1);
      expect(stored()).toEqual({ ...saved, done: true });
    });

    it.each([401, 403, 404])('ends on a %i answer', async (status) => {
      api.connectStatus.mockRejectedValue(new HttpErrorResponse({ status }));
      const watch = watcher();

      link().watch('saved', watch);
      await tick(1_000);

      expect(watch.ended).toHaveBeenCalledTimes(1);
      expect(api.connectStatus).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['a server error', () => Promise.reject(new HttpErrorResponse({ status: 503 }))],
      ['an unknown failure', () => Promise.reject(new Error('offline'))],
      ['an early pending answer', () => Promise.resolve({ status: 'pending' })],
      ['a connection without computer', () => Promise.resolve({ status: 'connected' })],
    ])('asks again only after the retry pause on %s', async (_, answer) => {
      api.connectStatus.mockImplementationOnce(answer);
      const watch = watcher();

      link().watch('saved', watch);
      await tick(99);
      expect(api.connectStatus).toHaveBeenCalledTimes(1);
      await tick(1);

      expect(api.connectStatus).toHaveBeenCalledTimes(2);
      expect(watch.connected).not.toHaveBeenCalled();
      expect(watch.ended).not.toHaveBeenCalled();
    });

    it('asks again at once when the API held the question', async () => {
      api.connectStatus.mockImplementationOnce(
        () => new Promise((done) => setTimeout(() => done({ status: 'pending' }), 100)),
      );

      link().watch('saved', watcher());
      await tick(100);

      expect(api.connectStatus).toHaveBeenCalledTimes(2);
    });

    it.each(['answer', 'failure'])('says nothing about a late %s after stopping', async (late) => {
      let settle = () => undefined as void;
      api.connectStatus.mockImplementation(
        () =>
          new Promise((done, fail) => {
            settle = () =>
              late === 'answer'
                ? done({ status: 'connected', computer: PC })
                : fail(new HttpErrorResponse({ status: 404 }));
          }),
      );
      const watch = watcher();

      const stop = link().watch('saved', watch);
      stop();
      settle();
      await tick(1_000);

      expect((api.connectStatus.mock.calls[0][2] as AbortSignal).aborted).toBe(true);
      expect(api.connectStatus).toHaveBeenCalledTimes(1);
      expect(watch.connected).not.toHaveBeenCalled();
      expect(watch.ended).not.toHaveBeenCalled();
      expect(stored()).toEqual(saved);
    });
  });
});
