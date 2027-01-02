import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import {
  LAUNCHED_MODULE_KEY,
  MODULE_FILE_PICK_WINDOW_MS,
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

  function setup(options: { enabled?: boolean; defaultThreshold?: boolean } = {}) {
    TestBed.configureTestingModule({
      providers: [
        { provide: MODULE_HOME_ON_RETURN, useValue: options.enabled ?? true },
        ...(options.defaultThreshold
          ? []
          : [{ provide: MODULE_HOME_AFTER_HIDDEN_MS, useValue: 1_000 }]),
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

  it('keeps the screen on a short app switch by default and only goes home after a long absence', () => {
    sessionStorage.setItem(LAUNCHED_MODULE_KEY, 'tv');
    setup({ defaultThreshold: true });
    // Saiu para o autenticador, o gerenciador de senhas ou as notas e voltou: a tela fica.
    leaveAndReturn(60_000);
    expect(navigate).not.toHaveBeenCalled();
    leaveAndReturn(TestBed.inject(MODULE_HOME_AFTER_HIDDEN_MS) + 1_000);
    expect(navigate).toHaveBeenCalledWith('/tv');
  });

  it('forgets a file picker that never took the window out of view', () => {
    sessionStorage.setItem(LAUNCHED_MODULE_KEY, 'tv');
    setup();
    vi.useFakeTimers({ toFake: ['Date'] });
    const input = document.createElement('input');
    input.type = 'file';
    document.body.append(input);
    // O seletor abriu por cima da página (sem esconder a janela) e foi fechado.
    input.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    input.remove();
    vi.setSystemTime(Date.now() + TestBed.inject(MODULE_FILE_PICK_WINDOW_MS) + 1_000);
    leaveAndReturn(5_000);
    expect(navigate).toHaveBeenCalledWith('/tv');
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

  it('keeps the module of the installed window when it reloads on the launch address of another module', () => {
    sessionStorage.setItem(LAUNCHED_MODULE_KEY, 'tv');
    vi.spyOn(window, 'location', 'get').mockReturnValue(
      new URL('http://localhost/treino/?uniover_app=treino') as unknown as Location,
    );
    setup();
    expect(sessionStorage.getItem(LAUNCHED_MODULE_KEY)).toBe('tv');
  });

  it('follows the latest launch address in a browser tab, which has no module of its own', () => {
    standalone = false;
    sessionStorage.setItem(LAUNCHED_MODULE_KEY, 'tv');
    vi.spyOn(window, 'location', 'get').mockReturnValue(
      new URL('http://localhost/treino/?uniover_app=treino') as unknown as Location,
    );
    setup();
    expect(sessionStorage.getItem(LAUNCHED_MODULE_KEY)).toBe('treino');
  });

  it('takes the app home on an iPhone that reports the installed app as fullscreen', () => {
    standalone = false;
    Object.defineProperty(window, 'matchMedia', {
      value: (query: string) => ({ matches: query === '(display-mode: fullscreen)' }),
      configurable: true,
    });
    const agent = vi.spyOn(window.navigator, 'userAgent', 'get');
    sessionStorage.setItem(LAUNCHED_MODULE_KEY, 'tv');
    setup();
    // Elsewhere a site in full screen is not an installed app.
    agent.mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/150.0 Safari/537.36');
    leaveAndReturn(5_000);
    expect(navigate).not.toHaveBeenCalled();
    agent.mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148');
    leaveAndReturn(5_000);
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/tv');
  });

  it('does not take a launch address outside the module start path as a module app', () => {
    vi.spyOn(window, 'location', 'get').mockReturnValue(
      new URL('http://localhost/?uniover_app=tv') as unknown as Location,
    );
    let consumer: ((params: { targetURL?: string }) => void) | undefined;
    Object.defineProperty(window, 'launchQueue', {
      value: { setConsumer: (fn: typeof consumer) => (consumer = fn) },
      configurable: true,
    });
    setup();
    expect(sessionStorage.getItem(LAUNCHED_MODULE_KEY)).toBeNull();
    consumer?.({ targetURL: 'http://localhost/ajustes?uniover_app=tv' });
    // Não é o ícone do módulo: é um endereço como outro qualquer, aberto como link, e a janela segue sem módulo.
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/ajustes?uniover_app=tv');
    expect(sessionStorage.getItem(LAUNCHED_MODULE_KEY)).toBeNull();
    leaveAndReturn(5_000);
    expect(navigate).toHaveBeenCalledOnce();
  });

  it('also goes home when the page comes back from the back/forward cache without a visibility change', () => {
    sessionStorage.setItem(LAUNCHED_MODULE_KEY, 'tv');
    setup();
    vi.useFakeTimers({ toFake: ['Date'] });
    visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    vi.setSystemTime(Date.now() + 5_000);
    visibility = 'visible';
    const restored = new Event('pageshow');
    Object.defineProperty(restored, 'persisted', { value: true });
    window.dispatchEvent(restored);
    expect(navigate).toHaveBeenCalledWith('/tv');
    // A volta já contou: o `visibilitychange` que alguns navegadores mandam depois não navega de novo.
    document.dispatchEvent(new Event('visibilitychange'));
    expect(navigate).toHaveBeenCalledTimes(1);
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

  it('does not take the icon launch over work in progress (a write in flight, an open workout, the queue sending)', () => {
    let consumer: ((params: { targetURL?: string }) => void) | undefined;
    Object.defineProperty(window, 'launchQueue', {
      value: { setConsumer: (fn: typeof consumer) => (consumer = fn) },
      configurable: true,
    });
    const { unsaved } = setup();
    const target = { targetURL: 'http://localhost/treino/?uniover_app=treino' };

    const stopSession = unsaved.register(() => true, 'session');
    consumer?.(target);
    stopSession();
    const stopSync = unsaved.register(() => true, 'sync');
    consumer?.(target);
    stopSync();
    const endRequest = unsaved.beginRequest();
    consumer?.(target);
    endRequest();
    expect(navigate).not.toHaveBeenCalled();

    consumer?.(target);
    expect(navigate).toHaveBeenCalledWith('/treino');
  });

  it.each([
    '/entrar',
    '/recuperar-senha',
    '/redefinir-senha',
    '/convite',
    '/compras/convite',
    '/tv/convite',
    '/pc/convite',
    '/ajustes/seguranca',
  ])(
    'never leaves %s when the person returns to the app (one-time secrets live only in that screen)',
    (route) => {
      sessionStorage.setItem(LAUNCHED_MODULE_KEY, 'tv');
      url = route;
      setup();
      leaveAndReturn(5_000);
      expect(navigate).not.toHaveBeenCalled();
    },
  );

  it('never moves away from a one-time secret or live use held in the unsaved registry', () => {
    sessionStorage.setItem(LAUNCHED_MODULE_KEY, 'tv');
    const { unsaved } = setup();
    const stopSecret = unsaved.register(() => true, 'secret');
    leaveAndReturn(5_000);
    stopSecret();
    unsaved.register(() => true, 'live');
    leaveAndReturn(5_000);
    expect(navigate).not.toHaveBeenCalled();
  });

  describe('a link the installed app captured (scope "/" with focus-existing hands it only to launchQueue)', () => {
    let consumer: ((params: { targetURL?: string }) => void) | undefined;

    function captureLinks(at = 'http://localhost/tv') {
      vi.spyOn(window, 'location', 'get').mockReturnValue(new URL(at) as unknown as Location);
      Object.defineProperty(window, 'launchQueue', {
        value: { setConsumer: (fn: typeof consumer) => (consumer = fn) },
        configurable: true,
      });
    }

    it.each([
      '/redefinir-senha?token=abc',
      '/convite?token=xyz#topo',
      '/treino/historico',
      '/treino/?uniover_app=treino',
    ])('opens %s in the TV app window instead of dropping it', (link) => {
      sessionStorage.setItem(LAUNCHED_MODULE_KEY, 'tv');
      url = '/tv';
      captureLinks();
      setup();
      consumer?.({ targetURL: `http://localhost${link}` });
      expect(navigate).toHaveBeenCalledExactlyOnceWith(link);
      // A janela segue sendo a do app da TV: a volta pelo ícone ainda leva à TV.
      expect(sessionStorage.getItem(LAUNCHED_MODULE_KEY)).toBe('tv');
    });

    /** A window the browser agreed to open: a copy of this one's session storage and a reference back to it. */
    const openedWindow = () => ({ opener: window as unknown, sessionStorage: { clear: vi.fn() } });
    const LINK = 'http://localhost/redefinir-senha?token=abc';
    /** The next tap of the person, and what the app does right after it. */
    function tap() {
      document.body.click();
      vi.advanceTimersByTime(0);
    }

    it.each([
      ['/conectar/uniover.exe', ''],
      ['/conectar/conectar-uniover.cmd', 'uniover.cmd'],
    ])('downloads %s without leaving the screen, even over work in progress', (file, savedAs) => {
      captureLinks();
      const open = vi.spyOn(window, 'open').mockReturnValue(null);
      const downloads: { href: string; download: string | null }[] = [];
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
        this: HTMLAnchorElement,
      ) {
        downloads.push({ href: this.href, download: this.getAttribute('download') });
      });
      const { unsaved } = setup();
      unsaved.register(() => true, 'form');
      consumer?.({ targetURL: `http://localhost${file}` });
      expect(downloads).toEqual([{ href: `http://localhost${file}`, download: savedAs }]);
      expect(navigate).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
      expect(document.querySelector('a[download]')).toBeNull();
    });

    it('opens the link in a new window when this one holds work, so nothing is lost', () => {
      sessionStorage.setItem(LAUNCHED_MODULE_KEY, 'tv');
      captureLinks();
      const opened = openedWindow();
      const open = vi.spyOn(window, 'open').mockReturnValue(opened as unknown as Window);
      const { unsaved } = setup();
      unsaved.register(() => true, 'live');
      consumer?.({ targetURL: LINK });
      expect(navigate).not.toHaveBeenCalled();
      // With `noopener` the browser answers `null` even when it opens, and a refusal would go unnoticed.
      expect(open).toHaveBeenCalledExactlyOnceWith(LINK, '_blank');
      expect(opened.opener).toBeNull();
      expect(opened.sessionStorage.clear).toHaveBeenCalledOnce();
    });

    it('keeps a link whose new window the browser refused and opens it on the next tap', () => {
      vi.useFakeTimers();
      captureLinks();
      const open = vi.spyOn(window, 'open').mockReturnValue(null);
      const { unsaved } = setup();
      const endWork = unsaved.register(() => true, 'form');
      consumer?.({ targetURL: LINK });
      consumer?.({ targetURL: 'http://localhost/convite?token=xyz' });
      expect(navigate).not.toHaveBeenCalled();
      // A reload would drop the links, which live only in memory: they hold it even after the work ends.
      endWork();
      expect(unsaved.reasons()).toEqual(['live']);

      open.mockClear().mockReturnValue(openedWindow() as unknown as Window);
      tap();
      expect(open).toHaveBeenCalledExactlyOnceWith(LINK, '_blank');
      tap();
      expect(open).toHaveBeenLastCalledWith('http://localhost/convite?token=xyz', '_blank');
      expect(unsaved.hasUnsaved()).toBe(false);
      tap();
      expect(open).toHaveBeenCalledTimes(2);
      expect(navigate).not.toHaveBeenCalled();
    });

    it('with every new window refused, keeps the link until the work ends and then opens it here', () => {
      vi.useFakeTimers();
      captureLinks();
      vi.spyOn(window, 'open').mockReturnValue(null);
      const { unsaved } = setup();
      const endWork = unsaved.register(() => true, 'form');
      consumer?.({ targetURL: LINK });
      tap();
      expect(navigate).not.toHaveBeenCalled();
      expect(unsaved.reasons()).toContain('live');
      endWork();
      tap();
      expect(navigate).toHaveBeenCalledExactlyOnceWith('/redefinir-senha?token=abc');
      expect(unsaved.hasUnsaved()).toBe(false);
    });

    it('leaves alone the launch of the address already shown (a cold start through a link) and other origins', () => {
      captureLinks('http://localhost/convite?token=xyz');
      const open = vi.spyOn(window, 'open').mockReturnValue(null);
      setup();
      consumer?.({ targetURL: 'http://localhost/convite?token=xyz' });
      consumer?.({ targetURL: 'https://example.com/convite' });
      consumer?.({ targetURL: 'http://[' });
      consumer?.({});
      expect(navigate).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
    });

    it('opens a link to another module with the return-home rule switched off', () => {
      captureLinks('http://localhost/tv/?uniover_app=tv');
      setup({ enabled: false });
      consumer?.({ targetURL: 'http://localhost/tv/?uniover_app=tv' });
      expect(navigate).not.toHaveBeenCalled();
      consumer?.({ targetURL: 'http://localhost/treino/?uniover_app=treino' });
      expect(navigate).toHaveBeenCalledExactlyOnceWith('/treino/?uniover_app=treino');
    });

    it('opens captured links even with the return-home rule switched off', () => {
      captureLinks();
      setup({ enabled: false });
      consumer?.({ targetURL: 'http://localhost/redefinir-senha?token=abc' });
      expect(navigate).toHaveBeenCalledExactlyOnceWith('/redefinir-senha?token=abc');
      consumer?.({ targetURL: 'http://localhost/tv/?uniover_app=tv' });
      expect(navigate).toHaveBeenCalledOnce();
    });
  });

  it('does nothing when the rule is switched off', () => {
    sessionStorage.setItem(LAUNCHED_MODULE_KEY, 'tv');
    setup({ enabled: false });
    leaveAndReturn(5_000);
    expect(navigate).not.toHaveBeenCalled();
  });
});
