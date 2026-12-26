import { TestBed } from '@angular/core/testing';
import { PcFilesNameSheet } from './files-name-sheet';

describe('PcFilesNameSheet', () => {
  interface Given {
    readonly initial?: string;
    readonly kind?: 'folder' | 'file';
    readonly busy?: boolean;
    readonly error?: string | null;
  }

  async function setup(given: Given = {}) {
    const fixture = TestBed.createComponent(PcFilesNameSheet);
    const set = (name: string, value: unknown) => fixture.componentRef.setInput(name, value);
    set('heading', 'Renomear');
    set('confirmLabel', 'Salvar');
    for (const [name, value] of Object.entries(given)) set(name, value);

    const heard: string[] = [];
    const accepted: string[] = [];
    fixture.componentInstance.accepted.subscribe((name) => accepted.push(name));
    fixture.componentInstance.stopped.subscribe(() => heard.push('stopped'));
    fixture.componentInstance.closed.subscribe(() => heard.push('closed'));

    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const dialog = root.querySelector('dialog')!;
    const field = root.querySelector<HTMLInputElement>('#pc-files-name')!;
    const confirm = root.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    const cancel = root.querySelector<HTMLButtonElement>('button[type="button"]')!;

    const type = async (value: string) => {
      field.value = value;
      field.dispatchEvent(new Event('input'));
      await fixture.whenStable();
    };
    const update = async (name: keyof Given, value: unknown) => {
      set(name, value);
      await fixture.whenStable();
    };
    // Straight to the form: a disabled button would hide what the component itself refuses.
    const submit = () => {
      const event = new Event('submit', { cancelable: true });
      root.querySelector('form')!.dispatchEvent(event);
      return event;
    };

    return {
      fixture,
      root,
      dialog,
      field,
      confirm,
      cancel,
      accepted,
      heard,
      type,
      update,
      submit,
    };
  }

  describe('initial value', () => {
    it('opens as a modal dialog with the heading and the confirm label', async () => {
      const { root, dialog, confirm } = await setup();

      expect(dialog.open).toBe(true);
      expect(dialog.getAttribute('aria-label')).toBe('Renomear');
      expect(root.querySelector('h2')!.textContent!.trim()).toBe('Renomear');
      expect(confirm.textContent!.trim()).toBe('Salvar');
    });

    it('starts empty, with nothing to confirm', async () => {
      const { field, confirm } = await setup();

      expect(field.value).toBe('');
      expect(confirm.disabled).toBe(true);
    });

    it('selects up to the extension when no kind is given', async () => {
      const { field, confirm } = await setup({ initial: 'relatorio.final.pdf' });

      expect(field.value).toBe('relatorio.final.pdf');
      expect([field.selectionStart, field.selectionEnd]).toEqual([0, 'relatorio.final'.length]);
      expect(confirm.disabled).toBe(false);
    });

    it('selects the whole name of a folder with a dot', async () => {
      const { field } = await setup({ initial: 'Fotos 2024.1', kind: 'folder' });

      expect([field.selectionStart, field.selectionEnd]).toEqual([0, 'Fotos 2024.1'.length]);
    });

    it.each(['Fotos', '.gitignore'])('selects the whole of %s', async (initial) => {
      const { field } = await setup({ initial });

      expect([field.selectionStart, field.selectionEnd]).toEqual([0, initial.length]);
    });

    it('takes a new initial value over what was typed', async () => {
      const { field, type, update, submit, accepted } = await setup({ initial: 'a.txt' });
      await type('b.txt');

      await update('initial', 'c.txt');
      submit();

      expect(field.value).toBe('c.txt');
      expect(accepted).toEqual(['c.txt']);
    });
  });

  describe('validation', () => {
    it.each(['', '   '])('refuses the name "%s"', async (name) => {
      const { confirm, type, submit, accepted } = await setup({ initial: 'a.txt' });
      await type(name);

      const event = submit();

      expect(confirm.disabled).toBe(true);
      expect(event.defaultPrevented).toBe(true);
      expect(accepted).toEqual([]);
    });

    it('limits the field to 255 characters', async () => {
      const { field } = await setup();

      expect(field.maxLength).toBe(255);
    });

    it('shows the error on the field and keeps what was typed', async () => {
      const { root, field, type, update } = await setup({ initial: 'a.txt' });
      await type('Fotos');
      expect(field.getAttribute('aria-invalid')).toBeNull();
      expect(field.getAttribute('aria-describedby')).toBeNull();

      await update('error', 'Já existe Fotos aqui.');

      const alert = root.querySelector('[role="alert"]')!;
      expect(alert.textContent!.trim()).toBe('Já existe Fotos aqui.');
      expect(field.getAttribute('aria-invalid')).toBe('true');
      expect(field.getAttribute('aria-describedby')).toBe(alert.id);
      expect(field.value).toBe('Fotos');

      await update('error', null);

      expect(root.querySelector('[role="alert"]')).toBeNull();
      expect(field.getAttribute('aria-invalid')).toBeNull();
    });
  });

  describe('confirm', () => {
    it('gives the typed name, as typed, and stays open', async () => {
      const { dialog, confirm, type, accepted, heard } = await setup();
      await type(' Nova Pasta ');

      confirm.click();

      expect(accepted).toEqual([' Nova Pasta ']);
      expect(dialog.open).toBe(true);
      expect(heard).toEqual([]);
    });

    it('does not reload the page on submit', async () => {
      const { submit, accepted } = await setup({ initial: 'a.txt' });

      expect(submit().defaultPrevented).toBe(true);
      expect(accepted).toEqual(['a.txt']);
    });

    it('does not ask again while the PC is working', async () => {
      const { field, confirm, submit, accepted } = await setup({ initial: 'a.txt', busy: true });

      submit();

      expect(field.readOnly).toBe(true);
      expect(confirm.disabled).toBe(true);
      expect(confirm.getAttribute('aria-busy')).toBe('true');
      expect(accepted).toEqual([]);
    });
  });

  describe('cancel', () => {
    it('closes without giving a name', async () => {
      const { dialog, cancel, accepted, heard } = await setup({ initial: 'a.txt' });

      cancel.click();

      expect(dialog.open).toBe(false);
      expect(heard).toEqual(['closed']);
      expect(accepted).toEqual([]);
    });

    it('stops the work before closing while the PC is working', async () => {
      const { dialog, cancel, heard } = await setup({ initial: 'a.txt', busy: true });

      cancel.click();

      expect(dialog.open).toBe(false);
      expect(heard).toEqual(['stopped', 'closed']);
    });

    it.each([false, true])('closes on Esc without stopping the work (busy: %s)', async (busy) => {
      const { dialog, heard } = await setup({ initial: 'a.txt', busy });

      dialog.dispatchEvent(new Event('cancel', { cancelable: true }));

      expect(dialog.open).toBe(false);
      expect(heard).toEqual(['closed']);
    });

    it('closes when the page asks, without stopping the work', async () => {
      const { fixture, dialog, heard } = await setup({ initial: 'a.txt', busy: true });

      fixture.componentInstance.close();

      expect(dialog.open).toBe(false);
      expect(heard).toEqual(['closed']);
    });
  });
});
