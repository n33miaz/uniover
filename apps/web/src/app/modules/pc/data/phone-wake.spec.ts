import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PcAvailability, type PcStatus } from '../../../core/modules/pc-availability';
import { SessionState, type AccountRole } from '../../../core/session/session-state';
import { status } from '../pc-test-kit';
import { PhoneWake } from './phone-wake';

const DESK = { id: 'pc-desk', name: 'Desk', online: true, current: true };
const NOTEBOOK = { id: 'pc-notebook', name: 'Notebook', online: false, current: false };
const MAC = '02:00:5e:10:20:30';
const urlOf = (id: string) => `/api/v1/devices/agents/${id}/wake`;

type AppWindow = Window & { Capacitor?: unknown };

function setup({ app = true, role = 'owner' as AccountRole, pcs = [DESK, NOTEBOOK] } = {}) {
  const plugin = {
    info: vi.fn(() =>
      Promise.resolve({ version: 1, known: true, localNetwork: true, needsPermission: false }),
    ),
    remember: vi.fn(() => Promise.resolve()),
    wake: vi.fn(() => Promise.resolve()),
  };
  if (app) (window as AppWindow).Capacitor = { Plugins: { UniOverWake: plugin } };
  const current = signal<PcStatus | null>(status({ online: true, agentId: DESK.id, pcs }));
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: PcAvailability, useValue: { status: current.asReadonly() } },
      { provide: SessionState, useValue: { isAuthenticated: () => true, role: () => role } },
    ],
  });
  const wake = TestBed.inject(PhoneWake);
  const http = TestBed.inject(HttpTestingController);
  const settle = async () => {
    TestBed.tick();
    await Promise.resolve();
    await Promise.resolve();
  };
  TestBed.tick();
  return { plugin, current, wake, http, settle };
}

describe('PhoneWake', () => {
  afterEach(() => {
    TestBed.inject(HttpTestingController).verify();
    delete (window as AppWindow).Capacitor;
  });

  it('hands the address of each PC seen connected to the app, once', async () => {
    const { plugin, current, http, settle } = setup();
    http.expectOne(urlOf(DESK.id)).flush({ mac: MAC });
    await settle();
    expect(plugin.remember).toHaveBeenCalledExactlyOnceWith({ id: DESK.id, mac: MAC });

    current.set(
      status({ online: true, agentId: DESK.id, pcs: [DESK, { ...NOTEBOOK, online: true }] }),
    );
    await settle();
    http.expectOne(urlOf(NOTEBOOK.id)).flush({ mac: MAC });
    await settle();
    expect(plugin.remember).toHaveBeenCalledTimes(2);
  });

  it.each<[string, Parameters<typeof setup>[0]]>([
    ['in a browser', { app: false }],
    ['for a guest', { role: 'guest' }],
    ['with every PC off', { pcs: [{ ...DESK, online: false }, NOTEBOOK] }],
  ])('asks the API nothing %s', (_case, options) => {
    const { http } = setup(options);
    http.expectNone(urlOf(DESK.id));
    expect(http.match(() => true)).toEqual([]);
  });

  it.each([
    ['an older API', 405, null],
    ['a PC without the address', 200, { mac: null }],
    ['an answer it does not know', 200, 'x'],
  ])(
    'remembers nothing with %s, and asks again the next time the PC connects',
    async (_c, code, body) => {
      const { plugin, current, http, settle } = setup();
      http.expectOne(urlOf(DESK.id)).flush(body, { status: code, statusText: 'x' });
      await settle();
      expect(plugin.remember).not.toHaveBeenCalled();

      current.set(status({ online: false, agentId: DESK.id, pcs: [NOTEBOOK] }));
      await settle();
      current.set(status({ online: true, agentId: DESK.id, pcs: [DESK] }));
      await settle();
      http.expectOne(urlOf(DESK.id)).flush({ mac: MAC });
      await settle();
      expect(plugin.remember).toHaveBeenCalledOnce();
    },
  );

  it('says what the app knows, and nothing when it fails or in a browser', async () => {
    const { plugin, wake, http } = setup();
    http.expectOne(urlOf(DESK.id)).flush({ mac: null });
    expect(await wake.info(DESK.id)).toMatchObject({ known: true, localNetwork: true });
    plugin.info.mockRejectedValueOnce({ code: 'origin' });
    expect(await wake.info(DESK.id)).toBeNull();
    delete (window as AppWindow).Capacitor;
    expect(await wake.info(DESK.id)).toBeNull();
  });

  it('sends by the app and gives back the code of a refusal', async () => {
    const { plugin, wake, http } = setup();
    http.expectOne(urlOf(DESK.id)).flush({ mac: null });
    expect(await wake.wake(DESK.id)).toBeNull();
    expect(plugin.wake).toHaveBeenCalledExactlyOnceWith({ id: DESK.id });
    plugin.wake.mockRejectedValueOnce({ code: 'no_network' });
    expect(await wake.wake(DESK.id)).toBe('no_network');
    plugin.wake.mockRejectedValueOnce(new Error('x'));
    expect(await wake.wake(DESK.id)).toBe('failed');
  });
});
