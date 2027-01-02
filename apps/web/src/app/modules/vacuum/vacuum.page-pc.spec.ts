import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { SessionState } from '../../core/session/session-state';
import { createFakeVacuumPlugin, nativeError, type FakeVacuumPlugin } from './fake-vacuum-plugin';
import { PC, ROBOT, robotControls } from './vacuum-test-kit';
import { VacuumPage } from './vacuum.page';

const ROBOTS = '/api/v1/vacuum/robots';
const ROOM = { id: 'n1', family: 'tuya', name: 'Smart 700' };

describe('VacuumPage by the PC', () => {
  let app: FakeVacuumPlugin | null;
  let http: HttpTestingController;
  let fixture: ReturnType<typeof TestBed.createComponent<VacuumPage>>;
  let el: HTMLElement;

  const tick = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
  };
  const clean = (node: Element | null | undefined) =>
    node?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
  const text = (selector: string) => clean(el.querySelector(selector));
  const all = (selector: string) => [...el.querySelectorAll(selector)].map(clean);
  const button = (name: string) =>
    [...el.querySelectorAll('button')].find(
      (node) => (node.getAttribute('aria-label') ?? clean(node)) === name,
    );
  const press = async (name: string) => {
    button(name)!.click();
    await tick();
  };
  const refusal = (code: string) =>
    [
      { type: 'x/vacuum-refused', code },
      { status: 409, statusText: 'x' },
    ] as const;

  /** `phone`: the robots of the phone, or `null` in a browser. */
  async function open(phone: (typeof ROOM)[] | null, robots: object[] | number = [ROBOT]) {
    app = phone && createFakeVacuumPlugin(...phone);
    app?.install();
    fixture = TestBed.createComponent(VacuumPage);
    el = fixture.nativeElement;
    await tick();
    const list = http.expectOne(ROBOTS);
    if (typeof robots === 'number') list.flush(null, { status: robots, statusText: 'x' });
    else list.flush({ robots });
    await tick();
  }
  const answer = async (code?: string) => {
    const request = http.expectOne(`${ROBOTS}/r1/state`);
    if (code) request.flush(...refusal(code));
    else request.flush({ controls: robotControls() });
    await tick();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    TestBed.inject(SessionState).setUser({ id: 'a', email: 'a@example.com', displayName: 'A' });
  });
  afterEach(() => {
    fixture?.destroy();
    http.verify();
    app?.remove();
    vi.useRealTimers();
    localStorage.clear();
  });

  it('controls in a browser, where nothing of the phone is offered', async () => {
    await open(null);
    await answer();
    expect([text('h1'), text('.state')]).toEqual(['Robô da Sala', 'Carregando']);
    await press('Mais opções');
    expect(all('dialog .ui-row')).toEqual([
      'Achar o Robô',
      'Tempo de Limpeza 34 min',
      'Área Limpa 21 m²',
      'Usar pelo PC',
    ]);
  });

  it.each([
    ['agent_offline', 'Robô Indisponível', 'O PC está desligado.'],
    ['agent_outdated', 'Robô Indisponível', 'Atualize o UniOver no PC.'],
    ['unreachable', 'Robô sem Conexão', 'Veja se ele está ligado'],
    ['not_paired', 'A Chave Mudou', 'Entregue a chave de novo'],
  ])(
    'says what to do after %s, and still reaches the PCs of an own robot',
    async (code, title, words) => {
      await open(null);
      await answer(code);
      expect(text('.empty h2')).toBe(title);
      expect(text('.empty p')).toContain(words);
      expect(all('.empty button')).toEqual(['Tentar de Novo']);
      await press('Mais opções');
      expect(all('dialog .ui-row')).toEqual(['Usar pelo PC']);
    },
  );

  it('asks for the key when no PC has it', async () => {
    await open(null, [{ ...ROBOT, carriers: [{ ...PC, state: 'removing' }] }]);
    expect(text('.empty p')).toContain('Nenhum PC tem a chave deste robô.');
  });

  it('leaves the menu and the old state when the PC is gone at a press', async () => {
    await open(null);
    await answer();
    button('Mais opções')!.focus();
    await press('Mais opções');
    await press('Achar o Robô');
    http.expectOne(`${ROBOTS}/r1/commands`).flush(...refusal('agent_offline'));
    await tick(1_000);
    expect(el.querySelector('dialog')).toBeNull();
    expect(text('.empty [role=alert]')).toContain('O PC está desligado.');
    expect(document.activeElement).toBe(button('Mais opções'));
    await press('Tentar de Novo');
    http.expectOne(ROBOTS).flush({ robots: [ROBOT] });
    await tick();
    await answer();
    expect(text('.state')).toBe('Carregando');
    expect(el.querySelector('dialog')).toBeNull();
  });

  it('offers a reading, and only that, after a command without an answer', async () => {
    await open(null);
    await answer();
    await press('Limpar');
    http.expectOne(`${ROBOTS}/r1/commands`).flush({ outcome: 'uncertain' });
    await tick(60_000);
    expect(text('.strip [role=alert]')).toContain('O robô não confirmou');
    await press('Ler de Novo');
    http.expectOne({ method: 'GET', url: ROBOTS }).flush({ robots: [ROBOT] });
    await tick();
    await answer();
    expect(el.querySelector('.strip [role=alert]')).toBeNull();
  });

  it('says that the server did not answer, and reads again', async () => {
    await open(null, 503);
    expect(text('.empty p')).toBe('O servidor não respondeu. Confira a internet e tente de novo.');
    await press('Tentar de Novo');
    http.expectOne(ROBOTS).flush({ robots: [ROBOT] });
    await tick();
    await answer();
    expect(text('.state')).toBe('Carregando');
  });

  it.each([
    ['without a robot', []],
    ['with the module off', 404],
  ])('leaves a browser %s for Início', async (_name, robots) => {
    const go = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    await open(null, robots);
    expect(go).toHaveBeenCalledExactlyOnceWith('/', { replaceUrl: true });
    expect(el.textContent).not.toContain('Nenhum Robô Conectado');
  });

  it('keeps the search in the app, also for an account without a robot', async () => {
    const go = vi.spyOn(TestBed.inject(Router), 'navigateByUrl');
    await open([], []);
    expect(all('.empty button')).toEqual(['Procurar Robô']);
    expect(go).not.toHaveBeenCalled();
  });

  it('forgets only a robot of this phone', async () => {
    await open([], [ROBOT]);
    await answer('agent_offline');
    await press('Mais opções');
    expect(all('dialog .ui-row')).toEqual(['Conectar Outro Robô', 'Usar pelo PC']);
  });

  it('keeps the words of the phone for a robot of this phone', async () => {
    await open([ROOM], [{ ...ROBOT, carriers: [] }]);
    app!.state.mockRejectedValueOnce(nativeError('unreachable'));
    document.dispatchEvent(new Event('visibilitychange'));
    await tick();
    http.expectOne(ROBOTS).flush({ robots: [{ ...ROBOT, carriers: [] }] });
    await tick();
    expect(text('.empty p')).toBe('Veja se ele está ligado e se o celular está no Wi-Fi da casa.');
    await press('Mais opções');
    expect(all('dialog .ui-row')).toEqual([
      'Conectar Outro Robô',
      'Usar pelo PC',
      'Esquecer Este Robô',
    ]);
  });

  it('opens the sheet of the PCs from the menu, and reads the robots again when it closes', async () => {
    await open(null);
    await answer();
    await press('Mais opções');
    await press('Usar pelo PC');
    await tick(1_000);
    http.expectOne(ROBOTS).flush({ robots: [ROBOT] });
    http.expectOne('/api/v1/devices/agents/own').flush([]);
    await tick();
    expect(all('dialog h2')).toEqual(['Usar pelo PC']);
    expect(text('dialog .robot')).toBe('Robô da Sala');
    expect(text('dialog li')).toContain('Com a chave desde');
    await press('Fechar');
    await tick(1_000);
    expect(el.querySelector('dialog')).toBeNull();
    http.expectOne(ROBOTS).flush({ robots: [ROBOT] });
    await tick();
    await answer();
    expect(text('.state')).toBe('Carregando');
  });
});
