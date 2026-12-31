import { describe, expect, it, vi } from 'vitest';
import { watchNewWorker } from './new-worker-watch';

class FakeWorker extends EventTarget {
  state: ServiceWorkerState = 'installing';

  setState(state: ServiceWorkerState): void {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }
}

class FakeRegistration extends EventTarget {
  installing: FakeWorker | null = null;
  waiting: FakeWorker | null = null;
}

function setup(controller: FakeWorker | null = null) {
  const container = { controller } as unknown as ServiceWorkerContainer;
  const registration = new FakeRegistration();
  const watched = new WeakSet<ServiceWorker>();
  const onNewWorker = vi.fn();

  return { container, registration, watched, onNewWorker };
}

describe('watchNewWorker', () => {
  it('notifies for an existing waiting worker only when another worker controls the page', () => {
    const controller = new FakeWorker();
    const incoming = new FakeWorker();
    const { container, registration, watched, onNewWorker } = setup(controller);
    registration.waiting = incoming;

    watchNewWorker(
      container,
      registration as unknown as ServiceWorkerRegistration,
      watched,
      onNewWorker,
    );

    expect(onNewWorker).toHaveBeenCalledTimes(1);
  });

  it('does not notify for a waiting worker without a controller or when it is the controller', () => {
    const incoming = new FakeWorker();
    const firstInstall = setup();
    firstInstall.registration.waiting = incoming;
    watchNewWorker(
      firstInstall.container,
      firstInstall.registration as unknown as ServiceWorkerRegistration,
      firstInstall.watched,
      firstInstall.onNewWorker,
    );
    expect(firstInstall.onNewWorker).not.toHaveBeenCalled();

    const alreadyActive = setup(incoming);
    alreadyActive.registration.waiting = incoming;
    watchNewWorker(
      alreadyActive.container,
      alreadyActive.registration as unknown as ServiceWorkerRegistration,
      alreadyActive.watched,
      alreadyActive.onNewWorker,
    );
    expect(alreadyActive.onNewWorker).not.toHaveBeenCalled();
  });

  it('notifies when an installing worker reaches installed under another controller', () => {
    const registration = new FakeRegistration();
    const incoming = new FakeWorker();
    const { container, watched, onNewWorker } = setup(new FakeWorker());
    registration.installing = incoming;

    watchNewWorker(
      container,
      registration as unknown as ServiceWorkerRegistration,
      watched,
      onNewWorker,
    );
    incoming.setState('installed');

    expect(onNewWorker).toHaveBeenCalledTimes(1);
  });

  it('checks an installing worker that finished before it was observed', () => {
    const registration = new FakeRegistration();
    const incoming = new FakeWorker();
    incoming.state = 'installed';
    registration.installing = incoming;
    const { container, watched, onNewWorker } = setup(new FakeWorker());

    watchNewWorker(
      container,
      registration as unknown as ServiceWorkerRegistration,
      watched,
      onNewWorker,
    );

    expect(onNewWorker).toHaveBeenCalledTimes(1);
  });

  it('ignores other states and first installs that become the controller', () => {
    const registration = new FakeRegistration();
    const incoming = new FakeWorker();
    const { container, watched, onNewWorker } = setup();
    registration.installing = incoming;

    watchNewWorker(
      container,
      registration as unknown as ServiceWorkerRegistration,
      watched,
      onNewWorker,
    );
    incoming.setState('redundant');
    incoming.setState('installed');
    (container as { controller: ServiceWorker | null }).controller =
      incoming as unknown as ServiceWorker;
    incoming.setState('installed');

    expect(onNewWorker).not.toHaveBeenCalled();
  });

  it('watches each installing worker once and ignores missing workers', () => {
    const registration = new FakeRegistration();
    const incoming = new FakeWorker();
    const { container, watched, onNewWorker } = setup(new FakeWorker());
    const addStateChange = vi.spyOn(incoming, 'addEventListener');

    watchNewWorker(
      container,
      registration as unknown as ServiceWorkerRegistration,
      watched,
      onNewWorker,
    );
    registration.dispatchEvent(new Event('updatefound'));
    expect(addStateChange).not.toHaveBeenCalled();

    registration.installing = incoming;
    registration.dispatchEvent(new Event('updatefound'));
    registration.dispatchEvent(new Event('updatefound'));
    expect(addStateChange).toHaveBeenCalledTimes(1);

    incoming.setState('installed');
    expect(onNewWorker).toHaveBeenCalledTimes(1);
  });
});
