import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { UniOverVacuumControl } from '../../core/native/native-plugins';
import { VacuumRows } from './vacuum-rows';
import { VacuumStore, type VacuumNote } from './vacuum-store';
import { robotControls } from './vacuum-test-kit';
import type { VacuumUnit } from './vacuum-types';

const unit = (id: string): VacuumUnit => ({ id, name: 'Sala', controls: null, failure: null });

/** A switch, a choice, an action and a reading, in this order. */
const controls = (values: Parameters<typeof robotControls>[0] = {}): UniOverVacuumControl[] => {
  const all = robotControls(values);
  return ['cleaning', 'suction', 'dock', 'battery'].flatMap((id) =>
    all.filter((control) => control.id === id),
  );
};

const failed = (control: string, robot = 'n1'): VacuumNote => ({
  kind: 'failed',
  unit: robot,
  control,
  code: 'offline',
  text: 'Sem conexão com o robô',
});

describe('VacuumRows', () => {
  const note = signal<VacuumNote | null>(null);
  const command = vi.fn();

  beforeEach(() => {
    note.set(null);
    command.mockReset();
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.removeAttribute('open');
    };
    vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (
      this: HTMLDialogElement,
    ) {
      this.setAttribute('open', '');
    });
    vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function (
      this: HTMLDialogElement,
    ) {
      this.removeAttribute('open');
    });
    TestBed.configureTestingModule({
      providers: [{ provide: VacuumStore, useValue: { note, command } }],
    });
  });

  afterEach(() => vi.restoreAllMocks());

  async function render(shown = controls(), inSheet = false) {
    const fixture = TestBed.createComponent(VacuumRows);
    fixture.componentRef.setInput('unit', unit('n1'));
    fixture.componentRef.setInput('controls', shown);
    fixture.componentRef.setInput('inSheet', inSheet);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const rows = () => Array.from(el.querySelectorAll<HTMLElement>(':scope > ul > li > .ui-row'));
    const toggle = () => el.querySelector<HTMLInputElement>('input[role="switch"]')!;
    const dialog = () => el.querySelector('dialog');
    const options = () =>
      Array.from(el.querySelectorAll<HTMLButtonElement>('dialog button.ui-row'));
    return { fixture, el, rows, toggle, dialog, options };
  }

  const text = (node: Element, selector: string) =>
    node.querySelector(selector)?.textContent?.trim() ?? null;

  it('draws each kind of control with its label and present value', async () => {
    const { rows, toggle, dialog } = await render();

    expect(
      rows().map((row) => [row.tagName, text(row, '.ui-row-title'), text(row, '.value')]),
    ).toEqual([
      ['LABEL', 'Limpar', null],
      ['BUTTON', 'Sucção', 'Média'],
      ['BUTTON', 'Voltar à Base', null],
      ['DIV', 'Bateria', '82%'],
    ]);
    expect(toggle().checked).toBe(false);
    expect(rows()[1].getAttribute('aria-haspopup')).toBe('dialog');
    expect(dialog()).toBeNull();
  });

  it('follows the values when the robot tells new ones', async () => {
    const { fixture, rows, toggle } = await render();

    fixture.componentRef.setInput(
      'controls',
      controls({ cleaning: true, suction: 'high', battery: 0 }),
    );
    await fixture.whenStable();

    expect(toggle().checked).toBe(true);
    expect(rows().map((row) => text(row, '.value'))).toEqual([null, 'Alta', null, '0%']);
  });

  it.each([
    [false, true],
    [true, false],
  ])('sends the new value of a switch that was %s', async (value, next) => {
    const { toggle } = await render(controls({ cleaning: value }));

    toggle().click();

    expect(command.mock.calls).toStrictEqual([['n1', { control: 'cleaning', value: next }]]);
  });

  it('sends an action without a value', async () => {
    const { rows } = await render();

    rows()[2].click();

    expect(command.mock.calls).toStrictEqual([['n1', { control: 'dock' }]]);
  });

  it('opens the options of a choice and sends the picked one', async () => {
    const { fixture, el, rows, dialog, options } = await render();

    rows()[1].click();
    await fixture.whenStable();

    expect(dialog()?.hasAttribute('open')).toBe(true);
    expect(text(el, 'dialog h2')).toBe('Sucção');
    expect(options().map((option) => text(option, '.ui-row-title'))).toEqual([
      'Desligada',
      'Baixa',
      'Média',
      'Alta',
    ]);
    expect(options().map((option) => option.getAttribute('aria-current'))).toEqual([
      null,
      null,
      'true',
      null,
    ]);
    expect(command).not.toHaveBeenCalled();

    options()[3].click();
    await fixture.whenStable();

    expect(command.mock.calls).toStrictEqual([['n1', { control: 'suction', value: 'high' }]]);
    expect(dialog()).toBeNull();
  });

  it('closes the options without sending when they are dismissed', async () => {
    const { fixture, el, rows, dialog } = await render();
    rows()[1].click();
    await fixture.whenStable();

    el.querySelector<HTMLButtonElement>('button[aria-label="Fechar"]')!.click();
    await fixture.whenStable();

    expect(dialog()).toBeNull();
    expect(command).not.toHaveBeenCalled();
  });

  it('closes the options when the page changes to another robot', async () => {
    const { fixture, rows, dialog } = await render();
    rows()[1].click();
    await fixture.whenStable();

    fixture.componentRef.setInput('unit', unit('n2'));
    await fixture.whenStable();

    expect(dialog()).toBeNull();
  });

  it.each([
    [true, 'alert'],
    [false, null],
  ])('says the failure on its row, in a sheet: %s', async (inSheet, role) => {
    note.set(failed('suction'));

    const { rows } = await render(controls(), inSheet);

    expect(rows().map((row) => text(row, '.failure'))).toEqual([
      null,
      'Sem conexão com o robô',
      null,
      null,
    ]);
    expect(rows()[1].querySelector('.failure')!.getAttribute('role')).toBe(role);
  });

  it('says no failure of another robot, nor after the note changes', async () => {
    note.set(failed('suction', 'n2'));
    const { fixture, el } = await render();

    expect(el.querySelector('.failure')).toBeNull();

    note.set(failed('suction'));
    await fixture.whenStable();

    expect(el.querySelector('.failure')).not.toBeNull();

    note.set({ kind: 'sending', unit: 'n1' });
    await fixture.whenStable();

    expect(el.querySelector('.failure')).toBeNull();
  });
});
