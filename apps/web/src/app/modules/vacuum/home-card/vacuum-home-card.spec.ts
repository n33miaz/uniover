import { TestBed } from '@angular/core/testing';
import { createFakeVacuumPlugin, nativeError, type FakeVacuumPlugin } from '../fake-vacuum-plugin';
import { CLEANING, robotControls } from '../vacuum-test-kit';
import { VacuumHomeCard } from './vacuum-home-card';

const ROOM = { id: 'n1', family: 'tuya', name: 'Smart 700' };

describe('VacuumHomeCard', () => {
  let app: FakeVacuumPlugin;
  let fixture: ReturnType<typeof TestBed.createComponent<VacuumHomeCard>>;
  let el: HTMLElement;

  const settle = async () => {
    for (let turn = 0; turn < 4; turn++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
  };
  const clean = (node?: Element | null) => node?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
  const text = (selector: string) => clean(el.querySelector(selector));
  const names = () => [...el.querySelectorAll('button')].map(clean);
  const press = (name: string) =>
    [...el.querySelectorAll('button')].find((node) => clean(node) === name)!.click();
  const open = async (...units: (typeof ROOM)[]) => {
    app = createFakeVacuumPlugin(...units);
    app.install();
    fixture = TestBed.createComponent(VacuumHomeCard);
    fixture.componentRef.setInput('current', true);
    el = fixture.nativeElement;
    fixture.detectChanges();
  };
  afterEach(() => {
    fixture.destroy();
    app.remove();
  });

  it('waits, then shows the state, the battery and only the keys that do something', async () => {
    await open(ROOM);
    expect(el.querySelector('.ui-skeleton')).not.toBeNull();
    expect(names()).toEqual([]);
    await settle();
    expect(text('.name')).toBe('Smart 700');
    expect(text('.says')).toBe('Carregando · Bateria 82%');
    // It is in its base already.
    expect(names()).toEqual(['Limpar']);
  });

  it('pauses a robot that cleans and sends it to its base', async () => {
    await open(ROOM);
    app.state.mockResolvedValue({ controls: robotControls(CLEANING) });
    app.command.mockResolvedValue({
      controls: robotControls({ cleaning: false, state: 'paused', battery: 63 }),
    });
    await settle();
    expect(names()).toEqual(['Pausar', 'Voltar à Base']);
    press('Pausar');
    await settle();
    expect(app.command).toHaveBeenLastCalledWith({ id: 'n1', control: 'cleaning', value: false });
    expect(text('.says')).toBe('Em Pausa · Bateria 63%');
    press('Voltar à Base');
    await settle();
    expect(app.command).toHaveBeenLastCalledWith({ id: 'n1', control: 'dock' });
  });

  it('sends nothing while the last command waits', async () => {
    await open(ROOM);
    await settle();
    let answer!: () => void;
    app.command.mockReturnValue(
      new Promise((resolve) => (answer = () => resolve({ controls: robotControls(CLEANING) }))),
    );
    press('Limpar');
    await settle();
    expect(text('.says')).toBe('Enviando');
    press('Pausar');
    press('Voltar à Base');
    answer();
    await settle();
    expect(app.command).toHaveBeenCalledTimes(1);
    expect(text('.says')).toBe('Limpando · Bateria 64%');
  });

  it('leaves out what the robot does not tell or does not do', async () => {
    await open(ROOM);
    app.state.mockResolvedValue({
      controls: robotControls({ battery: undefined, state: null, dock: undefined }),
    });
    await settle();
    expect(text('.says')).toBe('Estado Não Informado');
    expect(names()).toEqual(['Limpar']);
  });

  it('says the error of the robot and why a command failed', async () => {
    await open(ROOM);
    app.state.mockResolvedValue({ controls: robotControls({ error: 'leftWheelUp' }) });
    await settle();
    expect(text('[role="alert"]')).toBe('Erro do robô: Roda Esquerda no Ar');
    app.command.mockRejectedValue(nativeError('uncertain'));
    press('Limpar');
    await settle();
    expect(text('[role="alert"]')).toBe('O robô não confirmou o pedido.');
  });

  it('asks nothing while another card is in front, and reads again when it comes back', async () => {
    await open(ROOM);
    await settle();
    const asked = () => app.state.mock.calls.length + app.list.mock.calls.length;
    const before = asked();
    fixture.componentRef.setInput('current', false);
    await settle();
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(asked()).toBe(before);
    expect(text('.says')).toBe('Carregando · Bateria 82%');
    app.state.mockResolvedValue({ controls: robotControls(CLEANING) });
    fixture.componentRef.setInput('current', true);
    fixture.detectChanges();
    // What it showed stays until the robot answers.
    expect(text('.says')).toBe('Carregando · Bateria 82%');
    await settle();
    expect(text('.says')).toBe('Limpando · Bateria 64%');
  });

  const mountAgain = async () => {
    fixture.destroy();
    fixture = TestBed.createComponent(VacuumHomeCard);
    fixture.componentRef.setInput('current', true);
    el = fixture.nativeElement;
    await settle();
  };

  it('comes back while a command is on its way, and says when it fails', async () => {
    await open(ROOM);
    await settle();
    let refuse!: () => void;
    app.command.mockReturnValue(
      new Promise((_, reject) => (refuse = () => reject(nativeError('uncertain')))),
    );
    press('Limpar');
    await mountAgain();
    expect(text('.says')).toBe('Enviando');
    refuse();
    await settle();
    expect(text('[role="alert"]')).toBe('O robô não confirmou o pedido.');
  });

  it.each([
    ['another card comes', () => fixture.componentRef.setInput('current', false)],
    ['the card is destroyed', () => fixture.destroy()],
  ])('reads no robot when %s before the list arrives', async (_, leave) => {
    await open(ROOM);
    leave();
    await new Promise((resolve) => setTimeout(resolve));
    await new Promise((resolve) => setTimeout(resolve));
    expect(app.state).not.toHaveBeenCalled();
  });

  it('says why the list of robots failed, even with a robot from before', async () => {
    await open(ROOM);
    await settle();
    app.list.mockRejectedValue(nativeError('permission'));
    await mountAgain();
    expect(text('.title')).toBe('Falta uma Permissão');
  });

  it('has a calm form without a robot', async () => {
    await open();
    await settle();
    expect(text('.title')).toBe('Nenhum Robô Conectado');
    expect(names()).toEqual([]);
  });

  it.each([
    ['unreachable', 'Robô sem Conexão', ['Tentar de Novo']],
    ['no_network', 'Celular sem Wi-Fi', ['Tentar de Novo']],
    ['permission', 'Falta uma Permissão', []],
  ])('has a calm form for "%s"', async (code, title, keys) => {
    await open(ROOM);
    app.state.mockRejectedValue(nativeError(code));
    await settle();
    expect(text('.title')).toBe(title);
    expect(names()).toEqual(keys);
  });
});
