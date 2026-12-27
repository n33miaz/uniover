import { answerBackGesture } from './back-gesture';

const APP =
  'Mozilla/5.0 (Linux; Android 14; wv) Chrome/140.0.0.0 Mobile Safari/537.36 UniOverApp/1.2.3';

/** Its own document, so that no observer of a test sees the dialogs of the next one. */
function setUp(userAgent = APP, hears = true) {
  const doc = document.implementation.createHTMLDocument();
  const told: string[] = [];
  const win = {
    navigator: { userAgent },
    document: doc,
    ...(hears ? { uniOverBack: { postMessage: (message: string) => told.push(message) } } : {}),
  } as unknown as Window & { uniOverCloseDialog?: () => boolean };
  answerBackGesture(win);
  const open = async (onCancel?: (event: Event) => void) => {
    const dialog = doc.createElement('dialog');
    if (onCancel) dialog.addEventListener('cancel', onCancel);
    doc.body.append(dialog);
    dialog.showModal();
    await seen();
    return dialog;
  };
  return { win, told, open };
}

/** The observer runs right after the change that it sees. */
const seen = () => Promise.resolve();

describe('answerBackGesture', () => {
  it('adds nothing outside the Android app', () => {
    expect(setUp('Mozilla/5.0 Chrome/140.0.0.0').win.uniOverCloseDialog).toBeUndefined();
  });

  it('closes nothing without an open dialog', async () => {
    const { win, open } = setUp();
    expect(win.uniOverCloseDialog?.()).toBe(false);
    (await open()).close();
    await seen();
    expect(win.uniOverCloseDialog?.()).toBe(false);
  });

  it('closes the dialog', async () => {
    const { win, open } = setUp();
    const dialog = await open();
    expect(win.uniOverCloseDialog?.()).toBe(true);
    expect(dialog.open).toBe(false);
  });

  it('leaves the closing to a dialog that does it by itself, as with Escape', async () => {
    const { win, open } = setUp();
    const cancel = vi.fn((event: Event) => event.preventDefault());
    const dialog = await open(cancel);
    expect(win.uniOverCloseDialog?.()).toBe(true);
    expect(cancel).toHaveBeenCalledOnce();
    expect(dialog.open).toBe(true);
  });

  it('closes the last one that opened, wherever it is in the page', async () => {
    const { win, open } = setUp();
    const first = await open();
    const second = await open();
    first.before(second);
    await seen();
    win.uniOverCloseDialog?.();
    expect([first.open, second.open]).toEqual([true, false]);
    await seen();
    win.uniOverCloseDialog?.();
    expect(first.open).toBe(false);
  });

  it('tells the app when the first dialog opens and when the last one closes', async () => {
    const { told, open } = setUp();
    const first = await open();
    const second = await open();
    expect(told).toEqual(['open']);
    second.close();
    await seen();
    expect(told).toEqual(['open']);
    // A screen that goes away takes its dialog with it, still open.
    first.remove();
    await seen();
    expect(told).toEqual(['open', 'closed']);
  });

  it('answers in an app whose WebView cannot hear the page', async () => {
    const { win, open } = setUp(APP, false);
    await open();
    expect(win.uniOverCloseDialog?.()).toBe(true);
  });
});
