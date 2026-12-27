import { TestBed } from '@angular/core/testing';
import { type MenuAction, SessionMenuSheet } from './session-menu-sheet';

function open(inputs: Record<string, boolean> = {}) {
  const fixture = TestBed.createComponent(SessionMenuSheet);
  for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
  const actions: MenuAction[] = [];
  const screen: boolean[] = [];
  const closed = vi.fn();
  fixture.componentInstance.action.subscribe((action) => actions.push(action));
  fixture.componentInstance.screen.subscribe((on) => screen.push(on));
  fixture.componentInstance.closed.subscribe(closed);
  fixture.detectChanges();
  const element = fixture.nativeElement as HTMLElement;
  const rows = () =>
    Array.from(element.querySelectorAll('button.ui-row .ui-row-title'), (title) =>
      title.textContent!.trim(),
    );
  const click = (label: string) => {
    Array.from(element.querySelectorAll('button'))
      .find((button) => button.textContent!.includes(label))!
      .click();
    fixture.detectChanges();
  };
  const set = (name: string, value: boolean) => {
    fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
  };
  const toggle = () => element.querySelector<HTMLInputElement>('input[role="switch"]');
  const hint = () => element.querySelector('.screen .ui-row-sub')?.textContent?.trim();
  return { element, actions, screen, closed, rows, click, set, toggle, hint };
}

const everything = {
  hasFocus: true,
  hasSteps: true,
  canSwitch: true,
  chosen: true,
  canFinish: true,
};

describe('SessionMenuSheet', () => {
  it('offers only what always applies by default', () => {
    const { rows, element } = open();
    expect(rows()).toEqual(['Exercícios do Treino', 'Adicionar Exercício', 'Cancelar Treino']);
    expect(element.textContent).not.toContain('Este Exercício');
  });

  it('asks for each thing the person taps', () => {
    const { rows, click, actions } = open(everything);
    for (const label of rows().filter((label) => label !== 'Cancelar Treino')) click(label);
    expect(actions).toEqual(['steps', 'skip', 'swap', 'plan', 'add', 'follow', 'finish']);
  });

  it('hides every exercise option without an exercise in focus', () => {
    const { rows } = open({ ...everything, hasFocus: false });
    expect(rows()).not.toContain('Como Fazer');
    expect(rows()).not.toContain('Pular Exercício');
    expect(rows()).not.toContain('Substituir Exercício');
  });

  it('keeps the steps of an exercise that cannot be skipped or replaced', () => {
    const { rows } = open({ hasFocus: true, hasSteps: true });
    expect(rows()).toContain('Como Fazer');
    expect(rows()).not.toContain('Pular Exercício');
    expect(rows()).not.toContain('Substituir Exercício');
  });

  it('leaves out the list of exercises where the screen already is that list', () => {
    expect(open({ showPlan: false }).rows()).not.toContain('Exercícios do Treino');
  });

  it('cancels the workout only after a confirmation', () => {
    const { element, click, actions } = open();
    const cancel = element.querySelector('button.ui-row.danger')!;
    expect(cancel.getAttribute('aria-expanded')).toBe('false');

    click('Cancelar Treino');
    expect(actions).toEqual([]);
    expect(cancel.getAttribute('aria-expanded')).toBe('true');
    expect(element.querySelector('[role="group"]')!.textContent).toContain('Não dá para desfazer.');

    click('Sim, Cancelar');
    expect(actions).toEqual(['discard']);
  });

  it('keeps training when the cancellation is given up', () => {
    const { element, click, actions } = open();
    click('Cancelar Treino');
    click('Continuar Treinando');
    expect(element.querySelector('[role="group"]')).toBeNull();
    expect(actions).toEqual([]);
  });

  it('opens with the screen switch, before every other option', () => {
    const { toggle, element } = open(everything);
    expect(element.querySelector('.ui-row')?.contains(toggle())).toBe(true);
    expect(element.textContent).toContain('Com a tela bloqueada');
  });

  it('disables the switch where the browser cannot keep the screen on', () => {
    const { toggle, hint } = open({ screenRefused: true });
    expect(toggle()!.disabled).toBe(true);
    expect(hint()).toBe('Este navegador não permite.');
  });

  it('passes the switch on, and describes what the device is doing', () => {
    const { toggle, hint, screen, set } = open({ screenSupported: true });
    expect(toggle()!.checked).toBe(false);
    expect(hint()).toBe('Desligada: a tela apaga no tempo do aparelho.');

    toggle()!.click();
    expect(screen).toEqual([true]);
    set('screenOn', true);
    expect(toggle()!.checked).toBe(true);
    expect(hint()).toBe('Ligada: a tela não apaga.');

    toggle()!.click();
    expect(screen).toEqual([true, false]);
  });

  it('turns the switch back off when the device refuses', () => {
    const { toggle, hint, set } = open({ screenSupported: true });
    toggle()!.click();
    set('screenRefused', true);
    expect(toggle()!.checked).toBe(false);
    expect(hint()).toBe('O aparelho recusou agora.');
  });

  it('tells the parent when it is closed, asking for nothing', () => {
    const { click, closed, actions } = open();
    click('Fechar');
    expect(closed).toHaveBeenCalledTimes(1);
    expect(actions).toEqual([]);
  });
});
