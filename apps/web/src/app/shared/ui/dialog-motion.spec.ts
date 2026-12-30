import { DIALOG_EXIT_TIMEOUT_MS, leaveDialog, restoreDialogFocus, onDialogBackdropClick, closeDialog } from './dialog-motion';

/** Animação de mentira: o que `leaveDialog` lê é só o fim (`finished`) e a contagem de repetições. */
function fakeAnimation(finished: Promise<unknown>, iterations = 1) {
  return {
    finished,
    effect: { getComputedTiming: () => ({ iterations }) },
  } as unknown as Animation;
}

describe('leaveDialog', () => {
  let dialog: HTMLDialogElement;

  beforeEach(() => {
    dialog = document.createElement('dialog');
    dialog.className = 'ui-dialog';
  });

  afterEach(() => vi.useRealTimers());

  it('finishes at once when nothing is animating (reduced motion, no transition)', () => {
    const done = vi.fn();
    leaveDialog(dialog, done);
    expect(dialog.classList.contains('closing')).toBe(true);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('waits for the transition to end before finishing, and only once', async () => {
    let end!: () => void;
    const finished = new Promise<void>((resolve) => (end = resolve));
    dialog.getAnimations = () => [fakeAnimation(finished)];
    const done = vi.fn();

    leaveDialog(dialog, done);
    leaveDialog(dialog, done); // um segundo pedido durante a saída não repete nada
    expect(done).not.toHaveBeenCalled();

    end();
    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1));
  });

  it('counts a cancelled transition as finished', async () => {
    dialog.getAnimations = () => [
      fakeAnimation(Promise.reject(new DOMException('', 'AbortError'))),
    ];
    const done = vi.fn();
    leaveDialog(dialog, done);
    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1));
  });

  it('gives up waiting after the safety timeout', () => {
    vi.useFakeTimers();
    dialog.getAnimations = () => [fakeAnimation(new Promise(() => undefined))];
    const done = vi.fn();
    leaveDialog(dialog, done);

    vi.advanceTimersByTime(DIALOG_EXIT_TIMEOUT_MS - 1);
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('does not wait for an animation that never ends (a spinner inside the sheet)', () => {
    dialog.getAnimations = () => [fakeAnimation(new Promise(() => undefined), Infinity)];
    const done = vi.fn();
    leaveDialog(dialog, done);
    expect(done).toHaveBeenCalledTimes(1);
  });
});

describe('restoreDialogFocus', () => {
  let opener: HTMLButtonElement;

  beforeEach(() => {
    opener = document.createElement('button');
    document.body.append(opener);
  });

  afterEach(() => {
    opener.remove();
    vi.restoreAllMocks();
  });

  it('focuses a connected, enabled opener', () => {
    const focus = vi.spyOn(opener, 'focus');
    restoreDialogFocus(opener);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['disabled', ''],
    ['hidden', ''],
    ['inert', ''],
    ['aria-hidden', 'true'],
  ])('does not focus a connected opener marked %s', (attribute, value) => {
    opener.setAttribute(attribute, value);
    const focus = vi.spyOn(opener, 'focus');
    restoreDialogFocus(opener);
    expect(focus).not.toHaveBeenCalled();
  });

  it('does not focus a detached opener', () => {
    opener.remove();
    const focus = vi.spyOn(opener, 'focus');
    restoreDialogFocus(opener);
    expect(focus).not.toHaveBeenCalled();
  });
});

describe('onDialogBackdropClick', () => {
  let dialog: HTMLDialogElement;
  let dismiss: () => void;
  const dialogBounds = { left: 100, top: 100, right: 400, bottom: 300, width: 300, height: 200 };

  beforeEach(() => {
    dialog = document.createElement('dialog');
    dialog.className = 'ui-dialog';
    // Mock getBoundingClientRect to return fixed bounds since jsdom doesn't compute layout
    vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue(dialogBounds as DOMRect);
    document.body.append(dialog);
    dismiss = vi.fn();
  });

  afterEach(() => {
    dialog.remove();
    vi.restoreAllMocks();
  });

  it('dismisses when pointerdown and click are both outside the dialog', () => {
    onDialogBackdropClick(dialog, dismiss);

    const outsideX = dialogBounds.left - 10;
    const outsideY = dialogBounds.top - 10;

    dialog.dispatchEvent(new PointerEvent('pointerdown', { clientX: outsideX, clientY: outsideY, isPrimary: true, button: 0 }));
    dialog.dispatchEvent(new MouseEvent('click', { clientX: outsideX, clientY: outsideY }));

    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  it('does not dismiss when pointerdown is outside but click is inside the dialog', () => {
    onDialogBackdropClick(dialog, dismiss);

    const outsideX = dialogBounds.left - 10;
    const outsideY = dialogBounds.top - 10;
    const insideX = dialogBounds.left + 10;
    const insideY = dialogBounds.top + 10;

    dialog.dispatchEvent(new PointerEvent('pointerdown', { clientX: outsideX, clientY: outsideY, isPrimary: true, button: 0 }));
    dialog.dispatchEvent(new MouseEvent('click', { clientX: insideX, clientY: insideY }));

    expect(dismiss).not.toHaveBeenCalled();
  });

  it('does not dismiss when pointerdown is inside the dialog', () => {
    onDialogBackdropClick(dialog, dismiss);

    const insideX = dialogBounds.left + 10;
    const insideY = dialogBounds.top + 10;

    dialog.dispatchEvent(new PointerEvent('pointerdown', { clientX: insideX, clientY: insideY, isPrimary: true, button: 0 }));
    dialog.dispatchEvent(new MouseEvent('click', { clientX: insideX, clientY: insideY }));

    expect(dismiss).not.toHaveBeenCalled();
  });

  it('resets on pointercancel', () => {
    onDialogBackdropClick(dialog, dismiss);

    const outsideX = dialogBounds.left - 10;
    const outsideY = dialogBounds.top - 10;

    dialog.dispatchEvent(new PointerEvent('pointerdown', { clientX: outsideX, clientY: outsideY, isPrimary: true, button: 0 }));
    dialog.dispatchEvent(new PointerEvent('pointercancel'));
    dialog.dispatchEvent(new MouseEvent('click', { clientX: outsideX, clientY: outsideY }));

    expect(dismiss).not.toHaveBeenCalled();
  });
});

describe('closeDialog', () => {
  let dialog: HTMLDialogElement;

  beforeEach(() => {
    dialog = document.createElement('dialog');
    dialog.className = 'ui-dialog';
    document.body.append(dialog);
  });

  afterEach(() => {
    dialog.remove();
  });

  it('closes an open dialog', () => {
    dialog.open = true;
    closeDialog(dialog);
    expect(dialog.open).toBe(false);
  });

  it('does nothing when dialog is already closed', () => {
    dialog.open = false;
    closeDialog(dialog);
    expect(dialog.open).toBe(false);
  });
});
