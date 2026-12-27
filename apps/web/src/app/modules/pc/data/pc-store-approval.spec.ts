import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { PcAvailability, type PcStatus } from '../../../core/modules/pc-availability';
import { SessionState } from '../../../core/session/session-state';
import { status } from '../pc-test-kit';
import { PcApi } from './pc-api';
import { PcDirect } from './pc-direct';
import { CANCELLED } from './pc-failure';
import { APPROVAL_ECHO_MS, PcStore } from './pc-store';

function setup(initial: PcStatus | null = status()) {
  const current = signal<PcStatus | null>(initial);
  const availability = {
    status: current.asReadonly(),
    apps: () => current()?.apps ?? [],
    capabilities: () => current()?.capabilities ?? [],
    volume: () => current()?.volume ?? null,
    inUse: () => null,
    refresh: vi.fn(() => Promise.resolve(true)),
  };
  const api = {
    pointer: vi.fn(() => Promise.resolve()),
    click: vi.fn(() => Promise.resolve()),
    key: vi.fn(() => Promise.resolve()),
    keyRelease: vi.fn<(key: string, options?: unknown) => Promise<void>>(() => Promise.resolve()),
    text: vi.fn(() => Promise.resolve()),
    edit: vi.fn(() => Promise.resolve()),
    media: vi.fn(() => Promise.resolve()),
    power: vi.fn<(...args: unknown[]) => Promise<string | null>>(() => Promise.resolve(null)),
    launch: vi.fn(() => Promise.resolve()),
    zoom: vi.fn<(steps: number) => Promise<void>>(() => Promise.resolve()),
    volume: vi.fn<(change: { level?: number; muted?: boolean }) => Promise<void>>(() =>
      Promise.resolve(),
    ),
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: PcAvailability, useValue: availability },
      { provide: PcApi, useValue: api },
    ],
  });
  return { store: TestBed.inject(PcStore), api, availability, current };
}

function signIn(id: string) {
  TestBed.inject(SessionState).setUser({
    id,
    email: `${id}@exemplo.com`,
    displayName: id,
    role: 'owner',
  });
}

describe('PcStore asking the computer again to approve this phone', () => {
  const pending = () =>
    new HttpErrorResponse({
      status: 403,
      error: { type: 'https://uniover.dev/problems/pc-device-pending', title: 'x' },
    });

  afterEach(() => vi.useRealTimers());

  it('sends a null movement and keeps the notice while the computer still waits for the answer', async () => {
    const { store, api } = setup();
    api.pointer.mockRejectedValueOnce(pending());
    const failure = await store.requestApproval();
    expect(api.pointer).toHaveBeenCalledWith(0, 0);
    expect(failure?.kind).toBe('device-pending');
    expect(store.notice()?.kind).toBe('device-pending');
  });

  it('an accepted request is not taken as approval: the state the computer reports right after decides', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { store, api } = setup();
    const retry = vi.spyOn(TestBed.inject(PcDirect), 'retryNow');
    api.pointer.mockRejectedValueOnce(pending());
    await store.requestApproval();
    // O pedido chega ao computador (que não responde ao movimento) e a leitura seguinte traz "aguardando".
    api.pointer.mockResolvedValueOnce(undefined).mockRejectedValueOnce(pending());
    const asked = store.requestApproval();
    await vi.advanceTimersByTimeAsync(APPROVAL_ECHO_MS - 1);
    expect(api.pointer).toHaveBeenCalledTimes(2);
    expect(store.notice()?.kind).toBe('device-pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(retry).not.toHaveBeenCalled();
    retry.mockRestore();
    expect((await asked)?.kind).toBe('device-pending');
    expect(store.notice()?.kind).toBe('device-pending');
  });

  it('clears the notice once the computer has approved the phone', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { store, api } = setup();
    const retry = vi.spyOn(TestBed.inject(PcDirect), 'retryNow');
    api.pointer.mockRejectedValueOnce(pending());
    await store.requestApproval();
    const asked = store.requestApproval();
    await vi.advanceTimersByTimeAsync(APPROVAL_ECHO_MS);
    expect(await asked).toBeNull();
    expect(store.notice()).toBeNull();
    expect(retry).toHaveBeenCalledOnce();
    retry.mockRestore();
  });

  it('after a power action waits for approval, asking again sends a harmless power request, not a movement', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { store, api } = setup();
    api.power.mockRejectedValueOnce(pending());
    expect((await store.startCountdown('SHUTDOWN')).failure?.kind).toBe('device-pending');
    const gone = new HttpErrorResponse({
      status: 409,
      error: { type: 'https://uniover.dev/problems/pc-power-countdown-gone', title: 'x' },
    });
    api.power.mockRejectedValueOnce(pending());
    const first = store.requestApproval();
    await vi.advanceTimersByTimeAsync(APPROVAL_ECHO_MS);
    expect(api.pointer).not.toHaveBeenCalled();
    expect((await first)?.kind).toBe('device-pending');
    const probe = api.power.mock.calls[1];
    expect(probe?.slice(0, 2)).toEqual(['CANCEL_SHUTDOWN', false]);
    expect(probe?.[2]).toMatch(/^[0-9a-f-]{36}$/);
    // Aprovado no PC: o cancelamento de uma contagem que não existe volta "já acabou", e isso libera.
    api.power.mockRejectedValueOnce(gone).mockRejectedValueOnce(gone);
    const asked = store.requestApproval();
    await vi.advanceTimersByTimeAsync(APPROVAL_ECHO_MS);
    expect(await asked).toBeNull();
    expect(store.notice()).toBeNull();
    expect(api.pointer).not.toHaveBeenCalled();
    expect(new Set(api.power.mock.calls.slice(1).map((call) => call[2])).size).toBe(3);
  });

  it('after power approval succeeds, a later control retry asks for control again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { store, api } = setup();
    api.power.mockRejectedValueOnce(pending());
    await store.startCountdown('SHUTDOWN');
    const gone = new HttpErrorResponse({
      status: 409,
      error: { type: 'https://uniover.dev/problems/pc-power-countdown-gone', title: 'x' },
    });
    api.power.mockRejectedValueOnce(gone).mockRejectedValueOnce(gone);
    const approved = store.requestApproval();
    await vi.advanceTimersByTimeAsync(APPROVAL_ECHO_MS);
    expect(await approved).toBeNull();

    api.pointer.mockRejectedValueOnce(pending());
    const retry = store.requestApproval();
    await vi.advanceTimersByTimeAsync(APPROVAL_ECHO_MS);
    await retry;
    expect(api.pointer).toHaveBeenCalledWith(0, 0);
    expect(api.power).toHaveBeenCalledTimes(3);
  });

  it('a power wait does not leak into the next account', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { store, api } = setup();
    signIn('conta-a');
    TestBed.tick();
    api.power.mockRejectedValueOnce(pending());
    await store.startCountdown('SHUTDOWN');
    signIn('conta-b');
    TestBed.tick();
    api.pointer.mockRejectedValueOnce(pending());
    const asked = store.requestApproval();
    await vi.advanceTimersByTimeAsync(APPROVAL_ECHO_MS);
    await asked;
    expect(api.pointer).toHaveBeenCalledWith(0, 0);
    expect(api.power).toHaveBeenCalledTimes(1);
  });

  it.each(['success', 'denial'] as const)(
    'asks for control after a direct power retry ends in %s',
    async (outcome) => {
      const { store, api } = setup();
      api.power.mockRejectedValueOnce(pending());
      expect((await store.startCountdown('SHUTDOWN')).failure?.kind).toBe('device-pending');

      if (outcome === 'denial') {
        api.power.mockRejectedValueOnce(
          new HttpErrorResponse({
            status: 403,
            error: { type: 'https://uniover.dev/problems/pc-device-denied', title: 'x' },
          }),
        );
      }
      const failure = await store.power('LOCK');
      expect(failure?.kind ?? null).toBe(outcome === 'denial' ? 'device-denied' : null);

      api.pointer.mockRejectedValueOnce(pending());
      api.power.mockRejectedValueOnce(pending());
      expect((await store.requestApproval())?.kind).toBe('device-pending');
      expect(api.pointer).toHaveBeenCalledWith(0, 0);
      expect(api.power).toHaveBeenCalledTimes(2);
    },
  );

  it('cancels the approval probe if the account changes before the second check', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { store, api } = setup();
    const retry = vi.spyOn(TestBed.inject(PcDirect), 'retryNow');
    signIn('primeira-conta');
    const approval = store.requestApproval();
    await vi.advanceTimersByTimeAsync(APPROVAL_ECHO_MS - 1);
    signIn('outra-conta');
    await vi.advanceTimersByTimeAsync(1);

    expect(await approval).toBe(CANCELLED);
    expect(api.pointer).toHaveBeenCalledOnce();
    expect(retry).not.toHaveBeenCalled();
    retry.mockRestore();
  });
});
