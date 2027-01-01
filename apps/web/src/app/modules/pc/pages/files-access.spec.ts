import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PcFilesAccess, type PcFilesAccessState } from '../data/pc-files-access';
import { PcFilesAccessRow } from './files-access';

const tidy = (element: Element | null | undefined) =>
  element?.textContent?.replace(/\s+/g, ' ').trim();

async function setup(initial: PcFilesAccessState | null) {
  const state = signal(initial);
  const turnOff = vi.fn<() => Promise<void>>(async () => state.set({ on: false, since: null }));
  TestBed.configureTestingModule({
    providers: [{ provide: PcFilesAccess, useValue: { state, pc: () => 'pc-1', turnOff } }],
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
  return { root, state, turnOff, button, press, fixture };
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
    expect(turnOff).toHaveBeenCalledTimes(1);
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
});
