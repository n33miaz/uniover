import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TrainingSheet } from './training-sheet';

@Component({
  imports: [TrainingSheet],
  // Test host: the texts below are test data, not screen copy.
  template: `<!-- eslint-disable @angular-eslint/template/i18n -->
    <app-training-sheet heading="Default sheet" (closed)="closed.set(closed() + 1)">
      <p class="content">Body</p>
      <button sheetAction type="button" class="extra">Extra</button>
    </app-training-sheet>`,
})
class DefaultHost {
  readonly closed = signal(0);
}

@Component({
  imports: [TrainingSheet],
  template: `<!-- eslint-disable @angular-eslint/template/i18n -->
    <app-training-sheet heading="Custom sheet" dismissLabel="Discard" />`,
})
class CustomLabelHost {}

describe('TrainingSheet', () => {
  let opener: HTMLButtonElement;

  beforeEach(() => {
    opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
  });

  afterEach(() => {
    opener.remove();
    vi.restoreAllMocks();
  });

  async function render() {
    const fixture = TestBed.createComponent(DefaultHost);
    fixture.detectChanges();
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const dialog = el.querySelector('dialog')!;
    const dismiss = el.querySelector<HTMLButtonElement>('.footer button.secondary')!;
    const closed = () => fixture.componentInstance.closed();
    return { el, dialog, dismiss, closed };
  }

  /** Keeps the exit running until `finish` is called, as a real CSS transition would. */
  function holdExit(dialog: HTMLDialogElement) {
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => (finish = resolve));
    const animation = { finished, effect: { getComputedTiming: () => ({ iterations: 1 }) } };
    dialog.getAnimations = () => [animation as unknown as Animation];
    return () => finish();
  }

  it('opens modally after render, named by its heading, with the projected content', async () => {
    const showModal = vi.spyOn(HTMLDialogElement.prototype, 'showModal');
    const { el, dialog, dismiss } = await render();
    const title = el.querySelector('h2')!;

    expect(showModal).toHaveBeenCalledTimes(1);
    expect(dialog.open).toBe(true);
    expect(title.textContent).toBe('Default sheet');
    expect(title.id).toMatch(/^training-sheet-title-\d+$/);
    expect(dialog.getAttribute('aria-labelledby')).toBe(title.id);
    expect(el.querySelector('.body .content')?.textContent).toBe('Body');
    expect(
      Array.from(el.querySelectorAll('.footer button')).map((b) => b.textContent?.trim()),
    ).toEqual(['Extra', 'Fechar']);
    expect(dismiss.textContent?.trim()).toBe('Fechar');
  });

  it('shows a custom dismiss label', () => {
    const fixture = TestBed.createComponent(CustomLabelHost);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;

    expect(el.querySelector('.footer button')?.textContent?.trim()).toBe('Discard');
  });

  it('leaves once however often it is asked, then restores focus and emits closed', async () => {
    const { dialog, dismiss, closed } = await render();
    const finish = holdExit(dialog);
    dismiss.focus();

    dismiss.click();
    dismiss.click();
    const cancel = new Event('cancel', { cancelable: true });
    dialog.dispatchEvent(cancel);

    expect(cancel.defaultPrevented).toBe(true);
    expect(dialog.classList).toContain('closing');
    expect(dialog.open).toBe(true);
    expect(closed()).toBe(0);

    finish();
    await vi.waitFor(() => expect(closed()).toBe(1));
    expect(dialog.open).toBe(false);
    expect(document.activeElement).toBe(opener);
  });

  it('closes on the cancel event and keeps the browser from closing it on its own', async () => {
    const { dialog, closed } = await render();
    const cancel = new Event('cancel', { cancelable: true });

    dialog.dispatchEvent(cancel);

    expect(cancel.defaultPrevented).toBe(true);
    expect(dialog.open).toBe(false);
    expect(document.activeElement).toBe(opener);
    expect(closed()).toBe(1);
  });

  describe('dragging the handle', () => {
    async function renderHandle() {
      const sheet = await render();
      const handle = sheet.el.querySelector<HTMLElement>('.grab')!;
      const capture = vi.fn();
      handle.setPointerCapture = capture;
      const pointer = (type: string, clientY: number, { button = 0, isPrimary = true } = {}) => {
        const event = new MouseEvent(type, { bubbles: true, button, clientY });
        handle.dispatchEvent(Object.assign(event, { isPrimary, pointerId: 7 }));
      };
      const translate = () => sheet.dialog.style.getPropertyValue('translate');
      const shift = () => sheet.dialog.style.getPropertyValue('--dialog-shift');
      return { ...sheet, capture, pointer, translate, shift };
    }

    it.each([
      ['a non-primary pointer', { isPrimary: false }],
      ['a right click', { button: 2 }],
    ])('ignores %s', async (_, init) => {
      const { dialog, capture, pointer, translate, closed } = await renderHandle();

      pointer('pointerdown', 100, init);
      pointer('pointermove', 300, init);
      pointer('pointerup', 300, init);

      expect(capture).not.toHaveBeenCalled();
      expect(dialog.classList).not.toContain('dragging');
      expect(translate()).toBe('');
      expect(closed()).toBe(0);
    });

    it('captures the pointer and does not let the sheet be dragged upwards', async () => {
      const { dialog, capture, pointer, translate } = await renderHandle();

      pointer('pointerdown', 100);
      pointer('pointermove', 20);

      expect(capture).toHaveBeenCalledWith(7);
      expect(dialog.classList).toContain('dragging');
      expect(translate()).toMatch(/^(0 )?0px$/);
    });

    it.each([
      ['released just short of 72px', 'pointerup', 171],
      ['cancelled past 72px', 'pointercancel', 300],
    ])('goes back when %s', async (_, end, clientY) => {
      const { dialog, pointer, translate, shift, closed } = await renderHandle();

      pointer('pointerdown', 100);
      pointer('pointermove', clientY);
      expect(translate()).not.toBe('');
      pointer(end, clientY);

      expect(translate()).toBe('');
      expect(shift()).toBe('');
      expect(dialog.classList).not.toContain('dragging');
      expect(dialog.open).toBe(true);
      expect(closed()).toBe(0);
    });

    it('closes from where the finger left it when released at 72px', async () => {
      const { dialog, pointer, translate, shift, closed } = await renderHandle();

      pointer('pointerdown', 100);
      pointer('pointermove', 172);
      pointer('pointerup', 172);

      expect(shift()).toBe('max(72px, 40px)');
      expect(translate()).toBe('');
      expect(dialog.open).toBe(false);
      expect(closed()).toBe(1);
    });
  });
});
