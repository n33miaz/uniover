import { removeKey, writeStamp } from './pwa-update-helpers';
import {
  ENTRY_RELOAD_PAGE_KEY,
  LAST_RELOAD_KEY,
  UPDATE_REFRESHING_KEY,
} from './pwa-update-options';
import { type HeldDestination, holdDestination, planReload } from './reload-destination';

/** The single reload of the page: where it goes, and what it records for the page that comes after it. */
export class PageReload {
  private reloading = false;
  /** O destino de uma navegação que falhou, para a próxima recarga (senão, recarrega onde está). */
  private held: HeldDestination | undefined;

  constructor(
    private readonly win: Window | null,
    private readonly bootScripts: () => readonly string[],
    private readonly destroyed: () => boolean,
    private readonly onFailed: () => void,
  ) {}

  /** A reload has started and did not fail. */
  get running(): boolean {
    return this.reloading;
  }

  /** Um alvo que não serve de destino deixa o que já estava guardado. */
  rememberTarget(target: string | undefined): void {
    this.held = holdDestination(target, Date.now()) ?? this.held;
  }

  forgetTarget(): void {
    this.held = undefined;
  }

  /** The last reload was on entry and this page has the same scripts as the one that asked for it. */
  entryReloadFailed(): boolean {
    try {
      return (
        this.win?.sessionStorage.getItem(ENTRY_RELOAD_PAGE_KEY) === this.bootScripts().join(' ')
      );
    } catch {
      return false;
    }
  }

  /**
   * Um único caminho de recarregamento. A marca no `sessionStorage` faz a página nova nascer já com o esqueleto, para o
   * fundo vazio nunca aparecer entre o fim da casca velha e o primeiro conteúdo da nova.
   */
  reload(onEntry = false): void {
    if (this.reloading || this.destroyed()) return;
    this.reloading = true;
    const win = this.win;
    try {
      const location = win?.location;
      if (!win || !location) throw new Error('Janela indisponível para recarregar.');
      writeStamp(win, UPDATE_REFRESHING_KEY);
      writeStamp(win, LAST_RELOAD_KEY);
      this.markEntryReload(win, onEntry);
      const current = `${location.pathname}${location.search}${location.hash}`;
      const plan = planReload(current, this.held, Date.now());
      if (plan.how === 'assign') location.assign(plan.url);
      else {
        if (plan.replace !== undefined) {
          win.history.replaceState(win.history.state, '', plan.replace);
        }
        location.reload();
      }
    } catch {
      // Só mostra erro se o recarregamento em si falhou; senão o toque sempre termina numa página nova.
      if (this.win) removeKey(this.win, UPDATE_REFRESHING_KEY);
      this.reloading = false;
      this.onFailed();
    }
  }

  private markEntryReload(win: Window, onEntry: boolean): void {
    if (!onEntry) return removeKey(win, ENTRY_RELOAD_PAGE_KEY);
    try {
      win.sessionStorage.setItem(ENTRY_RELOAD_PAGE_KEY, this.bootScripts().join(' '));
    } catch {
      // Without storage there is no guard to lift either.
    }
  }
}
