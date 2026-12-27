import { readNativeShell } from './native-shell';

/** What the back gesture of the Android app shares with the page. `MainActivity` has the same names and messages. */
interface BackWindow extends Window {
  /** Absent when the WebView of the phone does not let the page talk to the app this way. */
  readonly uniOverBack?: { postMessage(message: 'open' | 'closed'): void };
  /** Whether there was a dialog to close; one that refuses to close counts too. */
  uniOverCloseDialog?: () => boolean;
}

/**
 * Inside the Android app, lets the back gesture close the dialog on top, as Escape does, and tells the app when there is
 * one. The app decides the rest: the page before, or leaving.
 */
export function answerBackGesture(win: BackWindow): void {
  if (!readNativeShell(win.navigator.userAgent)) return;
  const dialogs = win.document.getElementsByTagName('dialog');
  /** In the order they opened, so the last one is on top. */
  let open: HTMLDialogElement[] = [];

  const update = () => {
    const now = Array.from(dialogs).filter((dialog) => dialog.open);
    const had = open.length > 0;
    open = [
      ...open.filter((dialog) => now.includes(dialog)),
      ...now.filter((dialog) => !open.includes(dialog)),
    ];
    const has = open.length > 0;
    if (has !== had) win.uniOverBack?.postMessage(has ? 'open' : 'closed');
  };
  new MutationObserver(update).observe(win.document, {
    attributeFilter: ['open'],
    childList: true,
    subtree: true,
  });

  win.uniOverCloseDialog = () => {
    const dialog = open[open.length - 1];
    if (!dialog) return false;
    if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close();
    return true;
  };
}
