import { registerServiceWorker } from './register-sw';

interface PolicyRules {
  createScriptURL(url: string): string;
}

/** Janela mínima: o container do service worker e, quando pedido, a fábrica de políticas do navegador. */
function fakeWindow(withTrustedTypes: boolean) {
  const registration = {} as ServiceWorkerRegistration;
  const register = vi.fn().mockResolvedValue(registration);
  const createPolicy = vi.fn((_name: string, rules: PolicyRules) => ({
    createScriptURL: (url: string) => ({ trusted: rules.createScriptURL(url) }),
  }));
  const win = {
    navigator: { serviceWorker: { register } },
    ...(withTrustedTypes ? { trustedTypes: { createPolicy } } : {}),
  } as unknown as Window;
  return { win, register, createPolicy, registration };
}

const OPTIONS = { scope: '/', updateViaCache: 'none' };

describe('registerServiceWorker with Trusted Types', () => {
  it('registers the address approved by the uniover#sw policy', async () => {
    const { win, register, createPolicy, registration } = fakeWindow(true);

    expect(await registerServiceWorker(win, true)).toBe(registration);

    expect(createPolicy).toHaveBeenCalledExactlyOnceWith('uniover#sw', expect.anything());
    expect(register).toHaveBeenCalledExactlyOnceWith({ trusted: '/sw.js' }, OPTIONS);
  });

  it('refuses any other address', async () => {
    const { win, createPolicy } = fakeWindow(true);
    await registerServiceWorker(win, true);
    const rules = createPolicy.mock.calls[0][1];

    expect(rules.createScriptURL('/sw.js')).toBe('/sw.js');
    for (const url of ['/outro.js', '/sw.js?v=1', 'https://exemplo.com/sw.js', '']) {
      expect(() => rules.createScriptURL(url)).toThrow(TypeError);
    }
  });

  it('creates the policy once, even when the registration is retried', async () => {
    const { win, register, createPolicy } = fakeWindow(true);

    await registerServiceWorker(win, true);
    await registerServiceWorker(win, true);

    expect(createPolicy).toHaveBeenCalledTimes(1);
    expect(register).toHaveBeenCalledTimes(2);
  });

  it('creates no policy outside production', async () => {
    const { win, createPolicy } = fakeWindow(true);

    await registerServiceWorker(win, false);

    expect(createPolicy).not.toHaveBeenCalled();
  });

  it('registers the plain address where the browser has no trustedTypes', async () => {
    const { win, register, registration } = fakeWindow(false);

    expect(await registerServiceWorker(win, true)).toBe(registration);

    expect(register).toHaveBeenCalledExactlyOnceWith('/sw.js', OPTIONS);
  });
});

describe('registerServiceWorker', () => {
  afterEach(() => Reflect.deleteProperty(window.navigator, 'serviceWorker'));

  class FakeWorker extends EventTarget {
    state = 'installing';
    postMessage = vi.fn();
  }

  class FakeRegistration {
    waiting: FakeWorker | null = null;
    installing: FakeWorker | null = null;
    update = vi.fn().mockResolvedValue(undefined);
    unregister = vi.fn().mockResolvedValue(true);
  }

  function stubServiceWorker(registration: FakeRegistration, controller: object | null) {
    const container = Object.assign(new EventTarget(), {
      controller,
      register: vi.fn().mockResolvedValue(registration),
    });
    Object.defineProperty(window.navigator, 'serviceWorker', {
      value: container,
      configurable: true,
    });
    return container;
  }

  it('does nothing outside production', async () => {
    const registration = new FakeRegistration();
    const container = stubServiceWorker(registration, null);
    expect(await registerServiceWorker(window, false)).toBeUndefined();
    expect(container.register).not.toHaveBeenCalled();
  });

  it('registers /sw.js at the root scope in production, never checking updates through the HTTP cache', async () => {
    const registration = new FakeRegistration();
    const container = stubServiceWorker(registration, null);
    expect(await registerServiceWorker(window, true)).toBe(registration);
    expect(container.register).toHaveBeenCalledWith('/sw.js', {
      scope: '/',
      updateViaCache: 'none',
    });
  });

  it('reports a failed registration to the caller', async () => {
    const container = stubServiceWorker(new FakeRegistration(), null);
    container.register.mockRejectedValue(new Error('bloqueado'));
    await expect(registerServiceWorker(window, true)).rejects.toThrow('bloqueado');
  });
});
