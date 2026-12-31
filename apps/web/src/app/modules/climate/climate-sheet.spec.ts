import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DIALOG_EXIT_TIMEOUT_MS } from '../../shared/ui/dialog-motion';
import { ClimateSheet } from './climate-sheet';

@Component({
  imports: [ClimateSheet],
  template: `
    <button type="button" class="opener">{{ openerLabel }}</button>
    @if (shown()) {
      <app-climate-sheet [heading]="heading()" (closed)="closed()">
        <p class="projected">{{ content }}</p>
      </app-climate-sheet>
    }
  `,
})
class Host {
  readonly openerLabel = 'Open';
  readonly content = 'Projected content';
  readonly shown = signal(false);
  readonly heading = signal('Fan speed');
  readonly closed = vi.fn();
}

@Component({
  imports: [ClimateSheet],
  template: `
    <app-climate-sheet [heading]="'First'" />
    <app-climate-sheet [heading]="'Second'" />
  `,
})
class TwoSheets {}

describe('ClimateSheet', () => {
  let showModal: ReturnType<typeof vi.spyOn>;
  let closeModal: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.removeAttribute('open');
    };
    showModal = vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (
      this: HTMLDialogElement,
    ) {
      this.setAttribute('open', '');
    });
    closeModal = vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function (
      this: HTMLDialogElement,
    ) {
      this.removeAttribute('open');
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  async function render() {
    const fixture = TestBed.createComponent(Host);
    const el = fixture.nativeElement as HTMLElement;
    // Focus only moves to elements that are in the document.
    document.body.append(el);
    await fixture.whenStable();
    const opener = el.querySelector<HTMLButtonElement>('.opener')!;
    opener.focus();
    fixture.componentInstance.shown.set(true);
    await fixture.whenStable();
    const dialog = el.querySelector('dialog')!;
    const closeButton = el.querySelector<HTMLButtonElement>('.x')!;
    const { closed } = fixture.componentInstance;
    return { fixture, el, opener, dialog, closeButton, closed };
  }

  function cancel(dialog: HTMLDialogElement): Event {
    const event = new Event('cancel', { cancelable: true });
    dialog.dispatchEvent(event);
    return event;
  }

  /** jsdom gives the dialog empty bounds at the origin, so negative coordinates are outside it. */
  function clickBackdrop(dialog: HTMLDialogElement): void {
    const at = { clientX: -10, clientY: -10 };
    dialog.dispatchEvent(new PointerEvent('pointerdown', { ...at, isPrimary: true, button: 0 }));
    dialog.dispatchEvent(new MouseEvent('click', at));
  }

  /** Gives the dialog an exit transition that never reports its end, so only the time limit ends it. */
  function holdExit(dialog: HTMLDialogElement): void {
    dialog.getAnimations = () => [
      {
        finished: new Promise(() => undefined),
        effect: { getComputedTiming: () => ({ iterations: 1 }) },
      } as unknown as Animation,
    ];
  }

  it('shows the title and the projected content in a modal dialog', async () => {
    const { dialog, closed } = await render();

    expect(dialog.querySelector('h2')?.textContent?.trim()).toBe('Fan speed');
    expect(dialog.querySelector('.projected')?.textContent).toBe('Projected content');
    expect(showModal).toHaveBeenCalledOnce();
    expect(showModal.mock.contexts[0]).toBe(dialog);
    expect(dialog.open).toBe(true);
    expect(closed).not.toHaveBeenCalled();
  });

  it('follows a change of title', async () => {
    const { fixture, dialog } = await render();

    fixture.componentInstance.heading.set('Swing');
    await fixture.whenStable();

    expect(dialog.querySelector('h2')?.textContent?.trim()).toBe('Swing');
  });

  it('labels each dialog with the id of its own title', async () => {
    const fixture = TestBed.createComponent(TwoSheets);
    await fixture.whenStable();
    const dialogs = [...(fixture.nativeElement as HTMLElement).querySelectorAll('dialog')];
    const ids = dialogs.map((dialog) => dialog.querySelector('h2')!.id);

    expect(dialogs).toHaveLength(2);
    expect(dialogs.map((dialog) => dialog.getAttribute('aria-labelledby'))).toEqual(ids);
    expect(new Set(ids).size).toBe(2);
    expect(ids.every(Boolean)).toBe(true);
  });

  it.each([
    ['the close button', (_: HTMLDialogElement, button: HTMLButtonElement) => button.click()],
    ['a click on the backdrop', (dialog: HTMLDialogElement) => clickBackdrop(dialog)],
    ['the cancel of the dialog', (dialog: HTMLDialogElement) => void cancel(dialog)],
  ])('closes once and gives the focus back on %s', async (_, dismiss) => {
    const { opener, dialog, closeButton, closed } = await render();
    closeButton.focus();

    dismiss(dialog, closeButton);
    dismiss(dialog, closeButton);

    expect(closed).toHaveBeenCalledOnce();
    expect(closeModal).toHaveBeenCalledOnce();
    expect(dialog.open).toBe(false);
    expect(document.activeElement).toBe(opener);
  });

  it('keeps the browser from closing the dialog by itself on cancel', async () => {
    const { dialog } = await render();

    expect(cancel(dialog).defaultPrevented).toBe(true);
  });

  it('stays open on a click inside the dialog', async () => {
    const { dialog, closed } = await render();

    dialog.querySelector<HTMLElement>('.projected')!.click();

    expect(dialog.open).toBe(true);
    expect(closed).not.toHaveBeenCalled();
  });

  it('emits once, after the exit, when several dismissals arrive during it', async () => {
    const { dialog, closeButton, closed } = await render();
    holdExit(dialog);
    vi.useFakeTimers();

    closeButton.click();
    cancel(dialog);
    clickBackdrop(dialog);

    expect(dialog.open).toBe(true);
    expect(closed).not.toHaveBeenCalled();

    vi.advanceTimersByTime(DIALOG_EXIT_TIMEOUT_MS);

    expect(closed).toHaveBeenCalledOnce();
    expect(dialog.open).toBe(false);
  });

  it('drops a pending exit when it is destroyed', async () => {
    const { fixture, el, opener, dialog, closeButton, closed } = await render();
    const focus = vi.spyOn(opener, 'focus');
    holdExit(dialog);
    vi.useFakeTimers();
    closeButton.click();

    fixture.componentInstance.shown.set(false);
    fixture.detectChanges();
    vi.advanceTimersByTime(DIALOG_EXIT_TIMEOUT_MS);

    expect(el.querySelector('dialog')).toBeNull();
    expect(closeModal).not.toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalled();
    expect(closed).not.toHaveBeenCalled();
  });
});
