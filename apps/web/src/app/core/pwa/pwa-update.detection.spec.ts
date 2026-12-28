import { TestBed } from '@angular/core/testing';
import { PWA_ENABLED, PwaUpdateService, UPDATE_CHECK_THROTTLE_MS } from './pwa-update.service';
import { stubLocks } from './pwa-update.auto-apply-test-kit';
import {
  FakeRegistration,
  FakeWorker,
  TAP_RULES,
  flush,
  stubServiceWorker,
} from './pwa-update.service-test-kit';

describe('PwaUpdateService: registration and update detection', () => {
  afterEach(() => {
    Reflect.deleteProperty(window.navigator, 'serviceWorker');
    Reflect.deleteProperty(window.navigator, 'locks');
    sessionStorage.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function setup(controller: object | null) {
    const registration = new FakeRegistration();
    const container = stubServiceWorker(registration, controller);
    stubLocks(1);
    TestBed.configureTestingModule({
      providers: [{ provide: PWA_ENABLED, useValue: true }, ...TAP_RULES],
    });
    const service = TestBed.inject(PwaUpdateService);
    service.start();
    return { registration, container, service };
  }

  it('does not offer an update on the very first install', async () => {
    const { registration, service } = setup(null);
    await flush();
    const incoming = new FakeWorker();
    registration.installing = incoming;
    registration.dispatchEvent(new Event('updatefound'));
    incoming.state = 'installed';
    incoming.dispatchEvent(new Event('statechange'));
    expect(service.updateReady()).toBe(false);
  });

  it('does not offer an update when the first worker already took the page before its installed event is seen', async () => {
    const { registration, container, service } = setup(null);
    await flush();
    const incoming = new FakeWorker();
    registration.installing = incoming;
    registration.dispatchEvent(new Event('updatefound'));
    // A primeira instalação já assumiu a página (`clients.claim()`) quando o aviso de "instalado" chega: ela é a versão atual.
    container.controller = incoming;
    container.dispatchEvent(new Event('controllerchange'));
    incoming.state = 'installed';
    incoming.dispatchEvent(new Event('statechange'));
    expect(service.updateReady()).toBe(false);
  });

  it('does not offer an update for a first worker that is already waiting and in control when registration resolves', async () => {
    const registration = new FakeRegistration();
    const incoming = new FakeWorker();
    incoming.state = 'installed';
    registration.waiting = incoming;
    const container = stubServiceWorker(registration, incoming);
    stubLocks(1);
    TestBed.configureTestingModule({
      providers: [{ provide: PWA_ENABLED, useValue: true }, ...TAP_RULES],
    });
    const service = TestBed.inject(PwaUpdateService);
    service.start();
    expect(container.controller).toBe(incoming);
    await flush();
    expect(service.updateReady()).toBe(false);
  });

  it('offers an update only for a second worker after the first one took over the first visit', async () => {
    const { registration, container, service } = setup(null);
    await flush();
    const first = new FakeWorker();
    registration.installing = first;
    registration.dispatchEvent(new Event('updatefound'));
    first.state = 'installed';
    first.dispatchEvent(new Event('statechange'));
    container.controller = first;
    container.dispatchEvent(new Event('controllerchange'));
    registration.installing = null;
    expect(service.updateReady()).toBe(false);

    const second = new FakeWorker();
    registration.installing = second;
    registration.dispatchEvent(new Event('updatefound'));
    second.state = 'installed';
    second.dispatchEvent(new Event('statechange'));
    expect(service.updateReady()).toBe(true);
  });

  it('offers an update when a new worker finishes installing under a controller', async () => {
    const { registration, service } = setup({});
    await flush();
    const incoming = new FakeWorker();
    registration.installing = incoming;
    registration.dispatchEvent(new Event('updatefound'));
    incoming.state = 'installed';
    incoming.dispatchEvent(new Event('statechange'));
    expect(service.updateReady()).toBe(true);
  });

  it('detects an update already installing when registration resolves', async () => {
    const { registration, service } = setup({});
    const incoming = new FakeWorker();
    incoming.state = 'installed';
    registration.installing = incoming;
    await flush();
    expect(service.updateReady()).toBe(true);
  });

  it('tries registration again when the first opening was offline and the connection returns', async () => {
    const registration = new FakeRegistration();
    const container = stubServiceWorker(registration, {});
    container.register.mockRejectedValueOnce(new Error('offline'));
    TestBed.configureTestingModule({
      providers: [{ provide: PWA_ENABLED, useValue: true }, ...TAP_RULES],
    });
    const service = TestBed.inject(PwaUpdateService);
    service.start();
    await flush();
    expect(container.register).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new Event('online'));
    await flush();
    expect(container.register).toHaveBeenCalledTimes(2);
  });

  it('checks the existing registration when the connection returns and avoids repeated checks', async () => {
    const { registration } = setup({});
    await flush();

    window.dispatchEvent(new Event('online'));
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(registration.update).toHaveBeenCalledTimes(1);

    vi.useFakeTimers();
    vi.advanceTimersByTime(UPDATE_CHECK_THROTTLE_MS);
    window.dispatchEvent(new Event('online'));
    await vi.runAllTimersAsync();
    expect(registration.update).toHaveBeenCalledTimes(2);
  });

  it('stays out of the way when disabled', () => {
    const container = stubServiceWorker(new FakeRegistration(), null);
    TestBed.configureTestingModule({ providers: [{ provide: PWA_ENABLED, useValue: false }] });
    TestBed.inject(PwaUpdateService).start();
    expect(container.register).not.toHaveBeenCalled();
  });
});
