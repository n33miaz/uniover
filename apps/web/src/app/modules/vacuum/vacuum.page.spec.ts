import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { routes } from '../../app.routes';
import { SessionState } from '../../core/session/session-state';
import {
  FOUND,
  UNKNOWN,
  createFakeVacuumPlugin,
  nativeError,
  type FakeVacuumPlugin,
} from './fake-vacuum-plugin';
import { CLEANING, robotControls } from './vacuum-test-kit';
import { VacuumPage } from './vacuum.page';

const ROOM = { id: 'n1', family: 'tuya', name: 'Smart 700' };
const OTHER = { id: 'n2', family: 'tuya', name: 'Smart 900' };
const SECRET = 'segredo-sintetico-do-projeto';
const KEY = '0123456789abcdef';

/** An answer that the test gives when it wants. */
function later<T>() {
  let answer!: (value: T) => void;
  let refuse!: (error: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => ([answer, refuse] = [resolve, reject]));
  return { promise, answer, refuse };
}

describe('VacuumPage', () => {
  let app: FakeVacuumPlugin;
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
  const nameOf = (node: Element) => node.getAttribute('aria-label') ?? clean(node);
  const button = (name: string) =>
    [...el.querySelectorAll('button')].find((node) => nameOf(node) === name);
  const press = async (name: string) => {
    button(name)!.click();
    await tick();
  };
  const row = (name: string) =>
    [...el.querySelectorAll<HTMLElement>('.ui-row')].find((node) => clean(node)!.startsWith(name));
  const type = async (label: string, value: string) => {
    const id = [...el.querySelectorAll('label')].find((node) => clean(node) === label)!.htmlFor;
    const field = el.querySelector<HTMLInputElement>(`#${id}`)!;
    field.value = value;
    field.dispatchEvent(new Event('input'));
    await tick();
    return field;
  };

  async function open(...units: (typeof ROOM)[]) {
    app = createFakeVacuumPlugin(...units);
    app.install();
    return show();
  }
  async function show() {
    fixture = TestBed.createComponent(VacuumPage);
    el = fixture.nativeElement;
    fixture.detectChanges();
    await tick();
  }

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
  });
  afterEach(() => {
    fixture?.destroy();
    app?.remove();
    vi.useRealTimers();
    localStorage.clear();
  });

  describe('without a robot', () => {
    it('has one thing to do, and says that Android will ask when it will', async () => {
      await open();
      expect(text('h1')).toBe('Aspirador');
      expect(text('.empty h2')).toBe('Nenhum Robô Conectado');
      expect(all('.empty button')).toEqual(['Procurar Robô']);
      expect(text('.empty')).not.toContain('Android');
      expect(button('Mais opções')).toBeUndefined();

      fixture.destroy();
      app.info.mockResolvedValue({ version: 1, needsPermission: true });
      await show();
      expect(text('.empty')).toContain('Android');
    });

    it('says how long the search takes, and lets the person leave it', async () => {
      await open();
      const search = later<{ units: [] }>();
      app.discover.mockReturnValue(search.promise);
      await press('Procurar Robô');
      expect(text('h2')).toBe('Procurando o Robô');
      expect(text('.searching')).toContain('A busca leva 20 segundos.');
      expect(text('.left')).toBe('Faltam 20 s');
      await tick(6_000);
      expect(text('.left')).toBe('Faltam 14 s');

      await press('Cancelar');
      expect(text('.empty h2')).toBe('Nenhum Robô Conectado');
      // The app still listens: a new search is the same one, which is not refused.
      await press('Procurar Robô');
      expect(app.discover).toHaveBeenCalledTimes(1);
      search.answer({ units: [] });
      await tick();
      expect(text('h2')).toBe('Nenhum Robô Encontrado');
    });

    it('shows one, two and an unknown one, which nobody can choose', async () => {
      await open();
      app.discover.mockResolvedValue({ units: [UNKNOWN, FOUND, { ...FOUND, id: 'f3' }] });
      await press('Procurar Robô');
      expect(text('h2')).toBe('Escolha o Robô');
      expect(all('.found .ui-row')).toEqual([
        'Smart 700',
        'Smart 700 (2)',
        'Aparelho sem Nome Ainda não funciona com este modelo Versão 3.5',
      ]);
      expect(el.querySelectorAll('.found button')).toHaveLength(2);
      expect(row('Aparelho')!.tagName).toBe('DIV');

      await press('Procurar de Novo');
      expect(app.discover).toHaveBeenCalledTimes(2);
    });

    it('says that nothing found can be connected', async () => {
      await open();
      app.discover.mockResolvedValue({ units: [UNKNOWN] });
      await press('Procurar Robô');
      expect(text('h2')).toBe('Nenhum Robô Compatível');
      expect(el.querySelectorAll('.found button')).toHaveLength(0);
    });

    it.each([
      ['permission', 'Permita'],
      ['no_network', 'Wi-Fi'],
      ['busy', 'Espere'],
      ['failed', 'Tente de novo'],
    ])('explains a search that ended with %s', async (code, words) => {
      await open();
      app.discover.mockRejectedValue(nativeError(code));
      await press('Procurar Robô');
      expect(text('[role=alert]')).toContain(words);
      expect(button('Procurar de Novo')).toBeDefined();
    });
  });

  describe('connecting', () => {
    async function choose() {
      await open();
      await press('Procurar Robô');
      row('Smart 700')!.click();
      await tick();
    }
    async function form() {
      await choose();
      await press('Continuar');
      await press('Continuar');
    }
    async function send() {
      await type('Access ID', ' projeto-1 ');
      await type('Access Secret', SECRET);
      await press('Conectar');
    }
    const secret = () => el.querySelector<HTMLInputElement>('input[type=password]')!;

    it('asks one thing at a time, and goes back the same way', async () => {
      await choose();
      expect([text('.count'), text('h2')]).toEqual(['Passo 1 de 3', 'Prepare o Robô']);
      expect(text('.steps')).toContain('Smart Life');
      expect(document.activeElement).toBe(el.querySelector('h2'));
      await press('Continuar');
      expect([text('.count'), text('h2')]).toEqual(['Passo 2 de 3', 'Crie Seu Projeto']);
      await press('Continuar');
      expect([text('.count'), text('h2')]).toEqual(['Passo 3 de 3', 'Conecte pelo Projeto']);
      expect(el.querySelectorAll('input')).toHaveLength(2);
      expect(button('Conectar')!.disabled).toBe(true);
      await press('Voltar');
      expect(text('h2')).toBe('Crie Seu Projeto');
      await press('Voltar');
      await press('Voltar');
      expect(text('h2')).toBe('Escolha o Robô');
    });

    it('gives the project to the app and opens the robot', async () => {
      await form();
      expect(row('Região')!.textContent).toContain('América (oeste)');
      row('Região')!.click();
      await tick();
      expect(all('dialog .ui-row')).toHaveLength(7);
      expect(text('dialog [aria-current=true]')).toBe('América (oeste)');
      [...el.querySelectorAll<HTMLElement>('dialog .ui-row')][2].click();
      await tick();
      await send();
      expect(app.connectByProject).toHaveBeenCalledExactlyOnceWith({
        id: 'f1',
        accessId: 'projeto-1',
        accessSecret: SECRET,
        region: 'eu',
      });
      expect(text('h1')).toBe('Smart 700');
      expect(text('.state')).toBe('Carregando');
    });

    it('holds the secret in a password field, empties it at the try and keeps it nowhere', async () => {
      await form();
      const answer = later<never>();
      app.connectByProject.mockReturnValue(answer.promise);
      const log = ['log', 'info', 'warn', 'error', 'debug'].map((level) =>
        vi.spyOn(console, level as 'log'),
      );
      await send();
      expect(secret().value).toBe('');
      expect(button('Conectando…')!.disabled).toBe(true);
      answer.refuse(nativeError('project_refused'));
      await tick();
      expect(secret().value).toBe('');
      expect(el.querySelector<HTMLInputElement>('input[type=text]')!.value.trim()).toBe(
        'projeto-1',
      );
      const kept = JSON.stringify([
        { ...localStorage },
        { ...sessionStorage },
        location.href,
        history.state,
        log.flatMap((spy) => spy.mock.calls),
        el.innerHTML,
      ]);
      expect(kept).not.toContain(SECRET);
      log.forEach((spy) => spy.mockRestore());
    });

    it.each([
      ['project_refused', 'Copie de novo'],
      ['wrong_region', 'Escolha a região'],
      ['not_linked', 'Vincule'],
      ['project_ended', 'Renove'],
      ['offline', 'internet'],
      ['unreachable', 'Veja se ele está ligado'],
      ['not_paired', 'chave'],
      ['no_network', 'Wi-Fi'],
      ['permission', 'Permita'],
      ['rate_limited', 'Espere 10 minutos'],
      ['busy', 'Espere'],
      ['not_known', 'modelo'],
      ['invalid', 'Confira'],
      ['anything else', 'Tente de novo'],
    ])('says in one sentence what to do after %s', async (code, words) => {
      await form();
      app.connectByProject.mockRejectedValue(nativeError(code));
      await send();
      const alert = el.querySelector('[role=alert]')!;
      expect(clean(alert)).toContain(words);
      expect(clean(alert)).not.toContain(code);
      expect(document.activeElement).toBe(alert);
      expect(text('h2')).toBe('Conecte pelo Projeto');
    });

    it('searches again when what it found is too old', async () => {
      await form();
      app.connectByProject.mockRejectedValue(nativeError('not_found'));
      await send();
      expect(text('[role=alert]')).toContain('Procure');
      await press('Procurar de Novo');
      expect(text('h2')).toBe('Escolha o Robô');
    });

    it('does not wait for another robot, which may be off', async () => {
      await open(OTHER);
      app.state.mockImplementation(({ id }) =>
        id === OTHER.id ? later<never>().promise : Promise.resolve({ controls: robotControls() }),
      );
      document.dispatchEvent(new Event('visibilitychange'));
      await press('Mais opções');
      row('Conectar Outro Robô')!.click();
      await tick();
      row('Smart 700')!.click();
      await tick();
      await press('Continuar');
      await press('Continuar');
      await send();
      expect(text('h1')).toBe('Smart 700');
      expect(text('.state')).toBe('Carregando');
    });

    it('takes a key of 16 characters instead', async () => {
      await choose();
      await press('Já Tenho a Chave');
      expect([text('.count'), text('h2')]).toEqual([null, 'Conecte pela Chave']);
      await type('Chave do robô (16 caracteres)', 'curta');
      expect(button('Conectar')!.disabled).toBe(true);
      await type('Chave do robô (16 caracteres)', KEY);
      app.connect.mockRejectedValueOnce(nativeError('not_paired'));
      await press('Conectar');
      expect(secret().value).toBe('');
      expect(text('[role=alert]')).toContain('chave');
      await type('Chave do robô (16 caracteres)', KEY);
      await press('Conectar');
      expect(app.connect).toHaveBeenLastCalledWith({ id: 'f1', key: KEY });
      expect(app.connectByProject).not.toHaveBeenCalled();
      expect(text('h1')).toBe('Smart 700');
    });

    it('asks only for the key in an app that does not read a project', async () => {
      app = createFakeVacuumPlugin();
      app.install('connectByProject');
      await show();
      await press('Procurar Robô');
      row('Smart 700')!.click();
      await tick();
      expect(text('h2')).toBe('Conecte pela Chave');
      await press('Voltar');
      expect(text('h2')).toBe('Escolha o Robô');
    });

    it('opens at once a robot that this phone already has', async () => {
      await open(ROOM);
      await press('Mais opções');
      row('Conectar Outro Robô')!.click();
      await tick();
      app.discover.mockResolvedValue({ units: [{ ...FOUND, id: ROOM.id }] });
      await press('Procurar de Novo');
      expect(all('.found .ui-row')).toEqual(['Smart 700 Já conectado']);
      row('Smart 700')!.click();
      await tick();
      expect(text('.state')).toBe('Carregando');
    });
  });

  describe('with a robot', () => {
    const controls = (values: Parameters<typeof robotControls>[0]) => ({
      controls: robotControls(values),
    });

    it('says the state and the battery in words', async () => {
      await open(ROOM);
      expect(text('h1')).toBe('Smart 700');
      expect(text('.state')).toBe('Carregando');
      expect(text('.battery')).toBe('82% de bateria');
      expect(el.querySelector('.head .dot')!.getAttribute('data-color')).toBe('green');
    });

    it('cleans and pauses with one key: shown at once, confirmed by the answer', async () => {
      await open(ROOM);
      const answer = later<ReturnType<typeof controls>>();
      app.command.mockReturnValueOnce(answer.promise);
      await press('Limpar');
      expect(app.command).toHaveBeenLastCalledWith({ id: 'n1', control: 'cleaning', value: true });
      expect(button('Pausar')).toBeDefined();
      expect([text('.state'), text('.strip [role=status]')]).toEqual(['Limpando', 'Enviando']);
      answer.answer(controls(CLEANING));
      await tick();
      expect(text('.battery')).toBe('64% de bateria');
      expect(text('.strip [role=status]')).toBe('Confirmado pelo robô');

      app.command.mockResolvedValueOnce(controls({ state: 'paused' }));
      await press('Pausar');
      expect(app.command).toHaveBeenLastCalledWith({ id: 'n1', control: 'cleaning', value: false });
      expect(text('.state')).toBe('Em Pausa');
      expect(button('Limpar')).toBeDefined();
    });

    it('sends the robot to its base without a value', async () => {
      await open(ROOM);
      app.command.mockReturnValueOnce(later<never>().promise);
      await press('Voltar à Base');
      expect(app.command.mock.calls).toEqual([[{ id: 'n1', control: 'dock' }]]);
      expect(text('.state')).toBe('Voltando à Base');
    });

    it('sends one command at a time, in order, and each of them once', async () => {
      await open(ROOM);
      const first = later<ReturnType<typeof controls>>();
      app.command.mockReturnValueOnce(first.promise);
      await press('Limpar');
      await press('Voltar à Base');
      expect(app.command).toHaveBeenCalledTimes(1);
      expect(text('.state')).toBe('Voltando à Base');
      first.answer(controls(CLEANING));
      await tick();
      expect(app.command.mock.calls.map(([{ control }]) => control)).toEqual(['cleaning', 'dock']);
    });

    it('changes suction and water in a sheet', async () => {
      await open(ROOM);
      expect(all('.air .ui-row')).toEqual(['Sucção Média', 'Água Pouca']);
      row('Sucção')!.click();
      await tick();
      expect(text('dialog h2')).toBe('Sucção');
      expect(all('dialog .ui-row')).toEqual(['Desligada', 'Baixa', 'Média', 'Alta']);
      app.command.mockReturnValueOnce(later<never>().promise);
      [...el.querySelectorAll<HTMLElement>('dialog .ui-row')][3].click();
      await tick();
      expect(app.command).toHaveBeenLastCalledWith({ id: 'n1', control: 'suction', value: 'high' });
      expect(all('.air .ui-row')[0]).toBe('Sucção Alta');
    });

    it('puts the rest in "Mais"', async () => {
      await open(ROOM);
      await press('Mais opções');
      expect(text('dialog h2')).toBe('Mais');
      expect(all('dialog .ui-row')).toEqual([
        'Achar o Robô',
        'Tempo de Limpeza 34 min',
        'Área Limpa 21 m²',
        'Conectar Outro Robô',
        'Usar pelo PC',
        'Esquecer Este Robô',
      ]);
      row('Achar o Robô')!.click();
      await tick();
      expect(app.command.mock.calls).toEqual([[{ id: 'n1', control: 'locate' }]]);
      expect(text('dialog [role=status]')).toBe('Confirmado pelo robô');
      app.command.mockRejectedValueOnce(nativeError('uncertain'));
      row('Achar o Robô')!.click();
      await tick();
      expect(text('dialog [role=alert]')).toBe('O robô não confirmou o pedido.');
    });

    it('does not draw what the robot does not offer, nor a kind it does not know', async () => {
      app = createFakeVacuumPlugin(ROOM);
      app.install();
      app.state.mockResolvedValue({
        controls: [
          ...robotControls({
            dock: undefined,
            water: undefined,
            suction: undefined,
            battery: undefined,
            locate: undefined,
            area: undefined,
          }),
          { id: 'map', kind: 'drawing', place: 'info', label: 'Mapa', value: 'x' },
          { id: 'quiet', kind: 'switch', place: 'comfort', label: 'Silencioso', value: false },
        ],
      });
      await show();
      expect(button('Voltar à Base')).toBeUndefined();
      expect(el.querySelector('.battery')).toBeNull();
      expect(all('.air .ui-row')).toEqual(['Silencioso']);
      app.command.mockReturnValueOnce(later<never>().promise);
      row('Silencioso')!.querySelector('input')!.click();
      await tick();
      expect(app.command).toHaveBeenLastCalledWith({ id: 'n1', control: 'quiet', value: true });
      await press('Mais opções');
      expect(all('dialog .ui-row')).toEqual([
        'Tempo de Limpeza 34 min',
        'Conectar Outro Robô',
        'Usar pelo PC',
        'Esquecer Este Robô',
      ]);
    });

    it('tells an error of the robot between the header and the ring', async () => {
      app = createFakeVacuumPlugin(ROOM);
      app.install();
      app.state.mockResolvedValue(controls({ error: 'leftWheelUp', state: 'standby' }));
      await show();
      expect(text('.strip [role=alert]')).toBe('Erro do robô: Roda Esquerda no Ar');
      expect(el.querySelector('.head .dot')!.getAttribute('data-color')).toBe('red');
      expect(button('Limpar')).toBeDefined();
    });

    it('says that the robot did not confirm, repeats nothing and offers to read again', async () => {
      await open(ROOM);
      app.command.mockRejectedValueOnce(nativeError('uncertain'));
      await press('Limpar');
      await tick(60_000);
      expect(app.command).toHaveBeenCalledTimes(1);
      expect(app.state).toHaveBeenCalledTimes(1);
      expect(text('.strip [role=alert]')).toBe('O robô não confirmou o pedido.');
      expect(text('.state')).toBe('Carregando');
      expect(el.querySelector('.head .dot')!.getAttribute('data-color')).toBe('yellow');

      app.state.mockResolvedValue(controls(CLEANING));
      await press('Ler de Novo');
      expect(app.command).toHaveBeenCalledTimes(1);
      expect(text('.state')).toBe('Limpando');
      expect(el.querySelector('.strip [role=alert]')).toBeNull();
    });

    it('drops what waited behind a command that failed', async () => {
      await open(ROOM);
      const first = later<never>();
      app.command.mockReturnValueOnce(first.promise);
      await press('Limpar');
      await press('Voltar à Base');
      first.refuse(nativeError('uncertain'));
      await tick();
      expect(app.command).toHaveBeenCalledTimes(1);
      expect(text('.state')).toBe('Carregando');
    });

    it.each([
      ['unreachable', 'Robô sem Conexão', 'Tentar de Novo'],
      ['no_network', 'Celular sem Wi-Fi', 'Tentar de Novo'],
      ['permission', 'Falta uma Permissão', 'Procurar Robô'],
      ['not_paired', 'A Chave Mudou', 'Conectar de Novo'],
      ['failed', 'Robô Indisponível', 'Tentar de Novo'],
    ])('has a way out when the reading ends with %s', async (code, title, way) => {
      app = createFakeVacuumPlugin(ROOM);
      app.install();
      app.state.mockRejectedValueOnce(nativeError(code));
      await show();
      expect(text('.empty h2')).toBe(title);
      expect(all('.empty button')).toEqual([way]);
      expect(button('Limpar')).toBeUndefined();
      // Only what does not need the robot.
      await press('Mais opções');
      expect(all('dialog .ui-row')).toEqual([
        'Conectar Outro Robô',
        'Usar pelo PC',
        'Esquecer Este Robô',
      ]);
    });

    it('has a way out when the app does not tell its robots', async () => {
      app = createFakeVacuumPlugin(ROOM);
      app.install();
      app.list.mockRejectedValueOnce(nativeError('failed'));
      await show();
      expect(text('.empty h2')).toBe('Robô Indisponível');
      await press('Tentar de Novo');
      expect(text('.state')).toBe('Carregando');
    });

    it('reads again when the page comes back to the front', async () => {
      await open(ROOM);
      app.state.mockResolvedValue(controls(CLEANING));
      document.dispatchEvent(new Event('visibilitychange'));
      await tick();
      expect(text('.state')).toBe('Limpando');
    });

    it('chooses between robots in the sheet that the name opens', async () => {
      app = createFakeVacuumPlugin(ROOM, OTHER);
      app.install();
      app.state.mockImplementation(async ({ id }) => controls(id === 'n2' ? CLEANING : {}));
      await show();
      await press('Smart 700, trocar de robô');
      expect(text('dialog h2')).toBe('Escolher o robô');
      expect(all('dialog .ui-row')).toEqual(['Smart 700 Carregando 82%', 'Smart 900 Limpando 64%']);
      row('Smart 900')!.click();
      await tick();
      expect(text('h1')).toBe('Smart 900');
      await press('Pausar');
      expect(app.command).toHaveBeenLastCalledWith({ id: 'n2', control: 'cleaning', value: false });
    });

    it('forgets a robot after one question', async () => {
      await open(ROOM, OTHER);
      await press('Mais opções');
      row('Esquecer Este Robô')!.click();
      await tick();
      expect(el.querySelector('dialog')!.getAttribute('aria-label')).toBe('Esquecer o robô?');
      expect(app.forget).not.toHaveBeenCalled();
      const confirm = async () => {
        el.querySelector<HTMLButtonElement>('dialog button.forget')!.click();
        await tick();
      };
      expect(text('dialog button.forget')).toContain('Esquecer Smart 700');
      app.forget.mockRejectedValueOnce(nativeError('failed'));
      await confirm();
      expect(text('dialog [role=alert]')).toContain('Tente de novo');
      await confirm();
      expect(app.forget).toHaveBeenLastCalledWith({ id: 'n1' });
      expect(el.querySelector('dialog')).toBeNull();
      expect(text('h1')).toBe('Smart 900');
    });
  });
});

describe('/aspirador', () => {
  const guest = (permissions: string[]) =>
    TestBed.inject(SessionState).setUser({
      id: 'convidado',
      email: 'convidado@example.com',
      displayName: 'Convidado',
      role: 'guest',
      permissions,
    });
  /** The guards of the address, as the shell asks them. */
  async function enters() {
    const shell = routes.find(({ path, children }) => path === '' && children)!;
    const { canMatch } = shell.children!.find(({ path }) => path === 'aspirador')!;
    TestBed.inject(Router).resetConfig([
      { path: 'aspirador', canMatch, children: [] },
      { path: '', pathMatch: 'full', children: [] },
    ]);
    await (await RouterTestingHarness.create()).navigateByUrl('/aspirador');
    return TestBed.inject(Router).url;
  }

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
  });
  afterEach(() => {
    delete (window as { Capacitor?: unknown }).Capacitor;
    localStorage.clear();
  });

  it('goes back to Início in a browser and in an older app', async () => {
    expect(await enters()).toBe('/');
  });

  it('opens in an app that controls robots', async () => {
    createFakeVacuumPlugin().install();
    expect(await enters()).toBe('/aspirador');
  });

  it('stays closed to a guest, as the card in Início', async () => {
    createFakeVacuumPlugin().install();
    guest(['module:tv']);
    expect(await enters()).toBe('/');
  });
});
