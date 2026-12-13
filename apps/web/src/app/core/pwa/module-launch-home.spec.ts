import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import {
  LAUNCHED_MODULE_KEY,
  MODULE_HOME_AFTER_HIDDEN_MS,
  MODULE_HOME_ON_RETURN,
  ModuleLaunchHome,
} from './module-launch-home';
import { UnsavedWork } from './unsaved-work';

describe('ModuleLaunchHome', () => {
  let visibility: DocumentVisibilityState;
  let url: string;
  let navigate: ReturnType<typeof vi.fn>;
  let standalone: boolean;

  beforeEach(() => {
    visibility = 'visible';
    url = '/ajustes';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
    standalone = true;
    // O jsdom não tem `matchMedia`: a janela é o app instalado enquanto `standalone` valer.
    Object.defineProperty(window, 'matchMedia', {
      value: (query: string) => ({ matches: standalone && query === '(display-mode: standalone)' }),
      configurable: true,
    });
  });

  afterEach(() => {
    sessionStorage.clear();
    Reflect.deleteProperty(window, 'launchQueue');
    Reflect.deleteProperty(window, 'matchMedia');
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function setup(options: { enabled?: boolean } = {}) {
    TestBed.configureTestingModule({
      providers: [
        { provide: MODULE_HOME_ON_RETURN, useValue: options.enabled ?? true },
        { provide: MODULE_HOME_AFTER_HIDDEN_MS, useValue: 1_000 },
      ],
    });
    const router = TestBed.inject(Router);
    vi.spyOn(router, 'url', 'get').mockImplementation(() => url);
    navigate = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true) as unknown as ReturnType<
      typeof vi.fn
    >;
    const service = TestBed.inject(ModuleLaunchHome);
    service.start();
    return { service, unsaved: TestBed.inject(UnsavedWork) };
  }

  /** A janela sai de vista por `ms` e volta (o toque no ícone de um app já aberto, no celular). */
  function leaveAndReturn(ms: number) {
    vi.useFakeTimers({ toFake: ['Date'] });
    visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    vi.setSystemTime(Date.now() + ms);
    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
  }

  it('takes the TV app back to the TV start screen when the person returns, wherever they had gone', () => {
    sessionStorage.setItem(LAUNCHED_MODULE_KEY, 'tv');
    setup();
    leaveAndReturn(5_000);
    expect(navigate).toHaveBeenCalledWith('/tv');
  });

  it('does nothing when the window is already on the module start screen (a panel open on it stays)', () => {
    sessionStorage.setItem(LAUNCHED_MODULE_KEY, 'tv');
    url = '/tv?painel=apps';
    setup();
    leaveAndReturn(5_000);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('ignores a blink shorter than the threshold', () => {
    sessionStorage.setItem(LAUNCHED_MODULE_KEY, 'treino');
    setup();
    leaveAndReturn(200);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('never moves away from work in progress', () => {
    sessionStorage.setItem(LAUNCHED_MODULE_KEY, 'treino');
    const { unsaved } = setup();
    unsaved.register(() => true, 'session');
    leaveAndReturn(5_000);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('stays on the screen after the window left to pick a file or photo', () => {
    sessionStorage.setItem(LAUNCHED_MODULE_KEY, 'tv');
    setup();
    const input = document.createElement('input');
    input.type = 'file';
    document.body.append(input);
    input.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    input.remove();
    leaveAndReturn(5_000);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('leaves the main app and the browser tab alone', () => {
    setup();
    leaveAndReturn(5_000);
    expect(navigate).not.toHaveBeenCalled();

    sessionStorage.setItem(LAUNCHED_MODULE_KEY, 'tv');
    standalone = false;
    leaveAndReturn(5_000);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('remembers the module from the launch address, so a reload elsewhere keeps the rule', () => {
    vi.spyOn(window, 'location', 'get').mockReturnValue(
      new URL('http://localhost/pc/?uniover_app=pc') as unknown as Location,
    );
    setup();
    expect(sessionStorage.getItem(LAUNCHED_MODULE_KEY)).toBe('pc');
  });

  it('goes to the module start screen when the browser hands over an icon launch (launch_handler)', () => {
    let consumer: ((params: { targetURL?: string }) => void) | undefined;
    Object.defineProperty(window, 'launchQueue', {
      value: { setConsumer: (fn: typeof consumer) => (consumer = fn) },
      configurable: true,
    });
    setup();
    consumer?.({ targetURL: 'http://localhost/tv/?uniover_app=tv' });
    expect(navigate).toHaveBeenCalledWith('/tv');
    expect(sessionStorage.getItem(LAUNCHED_MODULE_KEY)).toBe('tv');
  });

  it('does nothing when the rule is switched off', () => {
    sessionStorage.setItem(LAUNCHED_MODULE_KEY, 'tv');
    setup({ enabled: false });
    leaveAndReturn(5_000);
    expect(navigate).not.toHaveBeenCalled();
  });
});
