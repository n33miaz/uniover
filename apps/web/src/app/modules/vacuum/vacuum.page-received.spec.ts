import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { SessionState } from '../../core/session/session-state';
import { createFakeVacuumPlugin, type FakeVacuumPlugin } from './fake-vacuum-plugin';
import { FAMILIES, RECEIVED, ROBOT, robotControls } from './vacuum-test-kit';
import { VacuumPage } from './vacuum.page';

const ROBOTS = '/api/v1/vacuum/robots';
const STATE = `${ROBOTS}/r9/state`;
const COMMANDS = `${ROBOTS}/r9/commands`;
const NOW = new Date(2027, 0, 8, 10);
const WHOSE = 'app-received-from';

describe('VacuumPage of a robot received from the family', () => {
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
  const refuse = (url: string, status: number, body: object | null = null) =>
    http.expectOne(url).flush(body, { status, statusText: 'x' });

  /** Answers the list, the families and the readings that are on their way. */
  async function answer(robots: object[], state: string | null = null) {
    http.expectOne(ROBOTS).flush({ robots });
    await tick();
    http.match(({ url }) => url.endsWith('/household')).forEach((one) => one.flush(FAMILIES));
    for (const read of http.match(({ url }) => url.endsWith('/state')))
      if (state)
        read.flush({ type: 'x/vacuum-refused', code: state }, { status: 409, statusText: 'x' });
      else read.flush({ controls: robotControls() });
    await tick();
  }
  /** `phone`: inside the app, without a robot of its own. */
  async function open(robots: object[], phone = false, state: string | null = null) {
    app = phone ? createFakeVacuumPlugin() : null;
    app?.install();
    fixture = TestBed.createComponent(VacuumPage);
    el = fixture.nativeElement;
    await tick();
    await answer(robots, state);
  }
  const seenAgain = async () => {
    document.dispatchEvent(new Event('visibilitychange'));
    await tick();
  };

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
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

  it('says under the name whose it is and until when, and has the same controls', async () => {
    await open([{ ...RECEIVED, until: new Date(2027, 0, 11).toISOString() }]);
    expect([text('h1'), text('.state')]).toEqual(['Robô da Bia', 'Carregando']);
    expect(text(`.strip ${WHOSE}`)).toBe('De Bia Até domingo, 23h59');
    await press('Limpar');
    http.expectOne(COMMANDS).flush({ outcome: 'done', controls: robotControls() });
    await tick();
    expect(text('.strip [role=status]')).toBe('Confirmado pelo robô');
  });

  it('says only whose it is without an end, and nothing of an own robot', async () => {
    await open([RECEIVED]);
    expect(text(`.strip ${WHOSE}`)).toBe('De Bia');
    await seenAgain();
    await answer([ROBOT]);
    expect(text(`.strip ${WHOSE}`)).toBe('');
  });

  it('offers nothing of the holder in a browser', async () => {
    await open([RECEIVED]);
    await press('Mais opções');
    expect(all('dialog .ui-row')).toEqual([
      'Achar o Robô',
      'Tempo de Limpeza 34 min',
      'Área Limpa 21 m²',
    ]);
    expect(el.querySelectorAll('dialog .ui-group')).toHaveLength(1);
  });

  it('draws no menu without a row, and still says whose the robot is', async () => {
    await open([RECEIVED], false, 'agent_offline');
    expect(text('.empty p')).toBe('O PC está desligado. Ligue o PC e tente de novo.');
    expect(button('Mais opções')).toBeUndefined();
    expect(text(WHOSE)).toBe('De Bia');
  });

  it.each(['no_pc', 'unknown_robot', 'not_paired'])(
    'does not send who received the robot to give the key after %s',
    async (code) => {
      await open([RECEIVED], false, code);
      expect(text('.empty p')).toContain('O dono do robô precisa entregar');
      expect(text('.empty p')).not.toContain('celular');
    },
  );

  it('says in the notice of a command who gives the key', async () => {
    await open([RECEIVED]);
    await press('Limpar');
    refuse(COMMANDS, 409, { type: 'x/vacuum-refused', code: 'not_paired' });
    await tick(1_000);
    expect(el.textContent).toContain('O dono do robô precisa entregar');
    expect(el.textContent).not.toContain('pelo app do celular');
  });

  it('offers in the app only the connection of another robot', async () => {
    await open([RECEIVED], true);
    await press('Mais opções');
    expect(all('dialog .ui-row').slice(3)).toEqual(['Conectar Outro Robô']);
    expect(app!.state).not.toHaveBeenCalled();
  });

  it('names the holder in the sheet of the robots, only under the received one', async () => {
    await open([ROBOT, RECEIVED]);
    await press('Robô da Sala, trocar de robô');
    const rows = [...el.querySelectorAll('dialog .ui-row')];
    expect(rows.map((row) => clean(row.querySelector(WHOSE)))).toEqual([null, 'De Bia']);
    (rows[1] as HTMLElement).click();
    await tick(1_000);
    expect([text('h1'), text(`.strip ${WHOSE}`)]).toEqual(['Robô da Bia', 'De Bia']);
  });

  it.each([
    ['404', 404, null],
    ['403', 403, { type: 'https://uniover.app/problems/forbidden' }],
  ])(
    'tells the end of the access at a press that got %s, then leaves',
    async (_n, status, body) => {
      const go = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
      await open([RECEIVED]);
      await press('Mais opções');
      await press('Achar o Robô');
      refuse(COMMANDS, status, body);
      await tick(1_000);
      expect(text('.empty [role=alert]')).toBe('Seu acesso acabou.');
      expect(el.querySelector('dialog')).toBeNull();
      expect(button('Mais opções')).toBeUndefined();
      expect(document.activeElement).toBe(button('Tentar de Novo'));
      expect(go).not.toHaveBeenCalled();

      await press('Tentar de Novo');
      if (status === 404) await answer([]);
      else refuse(ROBOTS, status, body);
      await tick();
      expect(go).toHaveBeenCalledExactlyOnceWith('/', { replaceUrl: true });
    },
  );

  it('goes on with the own robot after the received one leaves the list', async () => {
    await open([ROBOT, RECEIVED]);
    await press('Robô da Sala, trocar de robô');
    el.querySelectorAll<HTMLElement>('dialog .ui-row')[1].click();
    await tick(1_000);
    await seenAgain();
    http.expectOne(ROBOTS).flush({ robots: [ROBOT] });
    await tick();
    http.expectOne(`${ROBOTS}/r1/state`).flush({ controls: robotControls() });
    http.expectNone(STATE);
    await tick();
    expect(text('h1')).toBe('Robô da Sala');
  });
});
