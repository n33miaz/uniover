import { TestBed } from '@angular/core/testing';
import { type PcFilesAction, PcFilesMenuSheet } from './files-menu-sheet';

const ACTIONS: readonly PcFilesAction[] = [
  { id: 'send', icon: 'send', label: 'Enviar arquivo' },
  { id: 'rename', icon: 'rename', label: 'Renomear', disabled: true },
  { id: 'delete', icon: 'trash', label: 'Apagar', disabled: false },
];

function setup(actions: readonly PcFilesAction[] = ACTIONS, about?: string) {
  const fixture = TestBed.createComponent(PcFilesMenuSheet);
  fixture.componentRef.setInput('heading', 'relatorio.pdf');
  fixture.componentRef.setInput('actions', actions);
  if (about !== undefined) fixture.componentRef.setInput('about', about);
  const events: string[] = [];
  fixture.componentInstance.chosen.subscribe((id) => events.push(`chosen:${id}`));
  fixture.componentInstance.closed.subscribe(() => events.push('closed'));
  document.body.append(fixture.nativeElement);
  fixture.detectChanges();
  const root: HTMLElement = fixture.nativeElement;
  const dialog = root.querySelector('dialog') as HTMLDialogElement;
  const buttons = () => Array.from(root.querySelectorAll('button'));
  const button = (id: string) =>
    root.querySelector(`button[data-action="${id}"]`) as HTMLButtonElement;
  return { fixture, root, dialog, buttons, button, events };
}

describe('PcFilesMenuSheet', () => {
  it('opens as a dialog named and titled by the heading', () => {
    const { fixture, root, dialog } = setup();
    expect(dialog.open).toBe(true);
    expect(dialog.getAttribute('aria-label')).toBe('relatorio.pdf');
    expect(root.querySelector('h2')?.textContent?.trim()).toBe('relatorio.pdf');
    fixture.destroy();
  });

  it('lists one button for each action, in the order given', () => {
    const { fixture, buttons } = setup();
    expect(buttons().map((b) => b.dataset['action'])).toEqual(['send', 'rename', 'delete']);
    expect(buttons().map((b) => b.textContent?.trim())).toEqual([
      'Enviar arquivo',
      'Renomear',
      'Apagar',
    ]);
    expect(buttons().map((b) => b.disabled)).toEqual([false, true, false]);
    expect(buttons().every((b) => b.type === 'button')).toBe(true);
    fixture.destroy();
  });

  it('shows the line about the file only when there is text', () => {
    const { fixture, root } = setup();
    expect(root.querySelector('p')).toBeNull();

    fixture.componentRef.setInput('about', '3 MB');
    fixture.detectChanges();
    expect(root.querySelector('p')?.textContent?.trim()).toBe('3 MB');

    fixture.componentRef.setInput('about', '');
    fixture.detectChanges();
    expect(root.querySelector('p')).toBeNull();
    fixture.destroy();
  });

  it('keeps an empty list when there is no action', () => {
    const { fixture, root, dialog, buttons } = setup([]);
    expect(dialog.open).toBe(true);
    expect(root.querySelector('ul')).not.toBeNull();
    expect(buttons()).toHaveLength(0);
    fixture.destroy();
  });

  it('closes in the same tap, before telling which action was chosen', () => {
    const { fixture, dialog, button, events } = setup();
    button('delete').click();
    expect(dialog.open).toBe(false);
    expect(events).toEqual(['closed', 'chosen:delete']);
    fixture.destroy();
  });

  it('ignores a tap on a disabled action', () => {
    const { fixture, dialog, button, events } = setup();
    button('rename').click();
    expect(dialog.open).toBe(true);
    expect(events).toEqual([]);
    fixture.destroy();
  });

  it('closes with Esc without choosing anything', async () => {
    const { fixture, dialog, events } = setup();
    const cancel = new Event('cancel', { cancelable: true });
    dialog.dispatchEvent(cancel);
    expect(cancel.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(events).toEqual(['closed']));
    expect(dialog.open).toBe(false);
    fixture.destroy();
  });
});
