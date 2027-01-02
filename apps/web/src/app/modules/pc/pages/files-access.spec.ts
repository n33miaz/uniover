import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PcFilesAccess, type PcFilesAccessState } from '../data/pc-files-access';
import { PcFilesError } from '../data/pc-files-trouble';
import { PcFilesAccessRow } from './files-access';

const tidy = (element: Element | null | undefined) =>
  element?.textContent?.replace(/\s+/g, ' ').trim();

async function setup(initial: PcFilesAccessState | null) {
  const state = signal(initial);
  const pc = signal<string | null>('pc-1');
  const turnOff = vi.fn<(pc: string | null) => Promise<void>>(async () =>
    state.set({ on: false, since: null }),
  );
  TestBed.configureTestingModule({
    providers: [{ provide: PcFilesAccess, useValue: { state, pc, turnOff } }],
  });
  const fixture = TestBed.createComponent(PcFilesAccessRow);
  await fixture.whenStable();
  const root = fixture.nativeElement as HTMLElement;
  const button = (text: string, within = '') =>
    [...root.querySelectorAll<HTMLButtonElement>(`${within} button`)].find(
      (each) => tidy(each) === text,
    );
  const press = async (text: string, within = '') => {
    button(text, within)!.click();
    await fixture.whenStable();
  };
  return { root, state, pc, turnOff, button, press, fixture };
}

describe('PcFilesAccessRow', () => {
  it.each([
    [null, ''],
    [{ on: true, since: '2027-01-01T12:00:00Z' }, 'Arquivos pelo celular: ativo desde 01/01/2027'],
    [{ on: true, since: null }, 'Arquivos pelo celular: ativo'],
    [{ on: false, since: null }, 'Arquivos pelo celular: desligado'],
  ])('tells what the PC answered (%#)', async (state, text) => {
    const { root, button } = await setup(state);
    expect(tidy(root.querySelector('p')) ?? '').toBe(text);
    // Turned off, there is no way to turn them on from here.
    expect(button('Desligar') !== undefined).toBe(state?.on === true);
    expect(root.querySelectorAll('button')).toHaveLength(state?.on ? 1 : 0);
  });

  it('turns off only after the answer, and says it is done at the PC that they come back', async () => {
    const { root, press, turnOff } = await setup({ on: true, since: null });
    await press('Desligar');
    expect(turnOff).not.toHaveBeenCalled();
    expect(tidy(root.querySelector('dialog'))).toContain('é preciso estar no PC');
    await press('Desligar', 'dialog');
    expect(turnOff.mock.calls).toEqual([['pc-1']]);
    await vi.waitFor(() => expect(root.querySelector('dialog')).toBeNull());
    expect(tidy(root.querySelector('p'))).toBe('Arquivos pelo celular: desligado');
  });

  it('keeps the question open with the reason when the PC could not', async () => {
    const { root, press, turnOff } = await setup({ on: true, since: null });
    turnOff.mockRejectedValueOnce(new Error('x'));
    await press('Desligar');
    await press('Desligar', 'dialog');
    expect(root.querySelector('dialog [role="alert"]')).not.toBeNull();
    expect(tidy(root.querySelector('p'))).toBe('Arquivos pelo celular: ativo');
  });

  const ON = { on: true, since: null };
  const notDone = 'Os arquivos não foram desligados.';
  const alert = (root: HTMLElement) => tidy(root.querySelector('[role="alert"]')) ?? '';

  it('another PC in use closes the question, which turns nothing off', async () => {
    const { root, press, pc, turnOff, fixture } = await setup(ON);
    await press('Desligar');
    pc.set('pc-2');
    await vi.waitFor(() => expect(root.querySelector('dialog')).toBeNull());
    await fixture.whenStable();
    expect(turnOff).not.toHaveBeenCalled();
    expect(alert(root)).toContain(notDone);
    // The next question is about the PC of now.
    await press('Desligar');
    expect(alert(root)).toBe('');
    await press('Desligar', 'dialog');
    expect(turnOff.mock.calls).toEqual([['pc-2']]);
  });

  it.each([
    [null, true],
    [{ on: false, since: null }, false],
  ])('the access that ends closes the question (%#)', async (ended, told) => {
    const { root, press, state, turnOff, fixture } = await setup(ON);
    await press('Desligar');
    state.set(ended);
    await vi.waitFor(() => expect(root.querySelector('dialog')).toBeNull());
    await fixture.whenStable();
    expect(turnOff).not.toHaveBeenCalled();
    expect(alert(root).includes(notDone)).toBe(told);
  });

  it('a request that was not sent is told, in the question or after it', async () => {
    const { root, press, turnOff, pc } = await setup(ON);
    const unsent = new PcFilesError({ kind: 'person', text: notDone });
    turnOff.mockRejectedValueOnce(unsent);
    await press('Desligar');
    await press('Desligar', 'dialog');
    expect(alert(root.querySelector('dialog')!)).toBe(notDone);
    let refuse!: (reason: unknown) => void;
    turnOff.mockImplementationOnce(() => new Promise((_, reject) => (refuse = reject)));
    await press('Desligar', 'dialog');
    pc.set('pc-2');
    await vi.waitFor(() => expect(root.querySelector('dialog')).toBeNull());
    refuse(unsent);
    await vi.waitFor(() => expect(alert(root)).toBe(notDone));
  });

  it('after it is done the focus is on something that exists', async () => {
    const { root, press, button } = await setup(ON);
    document.body.append(root);
    button('Desligar')!.focus();
    await press('Desligar');
    await press('Desligar', 'dialog');
    await vi.waitFor(() => expect(root.querySelector('dialog')).toBeNull());
    await vi.waitFor(() => expect(document.activeElement).toBe(root));
    root.remove();
  });

  it('while the question leaves, what the PC says next does not undo what was done', async () => {
    const { root, press, state, fixture } = await setup(ON);
    await press('Desligar');
    let end!: () => void;
    const finished = new Promise<void>((resolve) => (end = resolve));
    const motion = { effect: null, finished } as unknown as Animation;
    root.querySelector('dialog')!.getAnimations = () => [motion];
    await press('Desligar', 'dialog');
    // Turned off, the PC stops offering the files and is read again.
    state.set(null);
    await fixture.whenStable();
    end();
    await vi.waitFor(() => expect(root.querySelector('dialog')).toBeNull());
    expect(alert(root)).toBe('');
  });
});
