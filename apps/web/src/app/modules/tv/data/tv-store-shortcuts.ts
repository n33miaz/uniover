import { computed, inject, signal } from '@angular/core';
import { SlowCommandWatch } from '../../../core/connectivity/slow-command';
import { TvTransport } from './transport/tv-transport';
import { TvAccess } from './tv-access';
import { TvAdbPermission } from './tv-adb-permission';
import { TvApi } from './tv-api';
import { TV_CONFIG } from './tv-config';
import { adbNoPromptMessage, describeFailure } from './tv-errors';
import { withOrder } from './tv-order';
import { ReadWatch } from './tv-read-watch';
import { TvSelection } from './tv-selection';
import type { TvStoreFailures } from './tv-store-failures';
import type { TvShortcut } from './tv-types';

/**
 * A leitura de rotina dos apps (ao abrir o modal) pede à TV no máximo uma vez neste intervalo, por TV; "Atualizar lista"
 * pede sempre.
 */
export const QUIET_SHORTCUTS_REFRESH_MS = 5 * 60_000;

/** What the shortcuts need from the store that owns them. */
export interface TvStoreShortcutsHost {
  /** What the store holds still belongs to the account of the session. */
  readonly currentAccount: () => boolean;
  /** The server is starting up: the deadline of the first reading waits for it. */
  readonly waking: () => boolean;
  /** The server answers and the list is of this TV: an edit needs neither the PC nor the TV on. */
  readonly editable: () => boolean;
  /** Starts a call: checks the account and returns the epoch to check on the way back. */
  readonly begin: () => number;
  /** The answer still counts: neither the TV nor the account changed since `epoch`. */
  readonly live: (epoch: number) => boolean;
  /** The next number in the order of requests and events of the store. */
  readonly ticket: () => number;
  /** The list on the screen changed: keeps it on the device. */
  readonly save: (list: TvShortcut[]) => void;
  /** The action did not leave: tells the person why. */
  readonly blocked: (retry: () => void) => void;
  /** The server refused an edit asked with the number `asked`. */
  readonly failed: (error: unknown, asked: number, retry: () => void) => void;
  /** The server refused the order `ids`, and the list is already back to what it was. */
  readonly reorderFailed: (error: unknown, ids: readonly string[]) => void;
  /** The help sheet of an action on the TV that failed. */
  readonly failures: Pick<TvStoreFailures, 'fail' | 'open' | 'guardRetry'>;
  /** A command can reach the TV now. */
  readonly canSend: () => boolean;
  /** There is a session account and the list of TVs of it already arrived. */
  readonly ready: () => boolean;
  /** The TV in use is one the phone controls itself. */
  readonly byPhone: () => boolean;
  /** Tells the agent someone is here, so it can reconnect to the TV. */
  readonly presence: () => Promise<void>;
  /** A command left the remote. */
  readonly sent: () => void;
  /** Shows a short notice of something done. */
  readonly notify: (message: string) => void;
}

/**
 * The shortcuts of the TV in use: the list, the wait for its first reading, opening an app, the refresh, the edits and the
 * order. The order is the only thing the screen changes before the server confirms it, and it goes back to what it was if
 * the server refuses.
 *
 * Created by the store, in its injection context.
 */
export class TvStoreShortcuts {
  private readonly api = inject(TvApi);
  private readonly access = inject(TvAccess);
  private readonly config = inject(TV_CONFIG);
  /** Tells the person when a command takes long. */
  private readonly slow = inject(SlowCommandWatch);
  private readonly transport = inject(TvTransport);
  private readonly selection = inject(TvSelection);
  private readonly adbPermission = inject(TvAdbPermission);
  /** Quando a lista de apps foi pedida à TV pela última vez, por TV (limita a leitura de rotina ao abrir o modal). */
  private readonly shortcutsAskedAt = new Map<string, number>();

  private readonly _list = signal<TvShortcut[] | null>(null);
  private readonly watch = new ReadWatch(
    () => this.config.skeletonDelayMs,
    () => this.config.readTimeoutMs,
    () => this.host.waking(),
  );
  /** The last list the server confirmed, kept while a new order is not confirmed (the list goes back to it if refused). */
  private reorderBase: TvShortcut[] | null = null;
  /** The newest order asked and not sent yet: taps in a row become one request, always with the last order. */
  private reorderWanted: string[] | null = null;
  /** The request in progress; whoever asks for another order meanwhile joins it. */
  private reorderRun: Promise<boolean> | null = null;
  /** The list that came from the server during the request: applied right away, the screen would blink back one step. */
  private held: TvShortcut[] | null = null;

  constructor(private readonly host: TvStoreShortcutsHost) {}

  /** What the store holds, whoever the account is; the screen reads `list`. */
  readonly known = this._list.asReadonly();
  readonly list = computed(() => (this.host.currentAccount() ? this._list() : null));
  /** The list took longer than the short wait: only the shortcuts and the Apps panel show the waiting shape. */
  readonly loading = computed(
    () => this.host.currentAccount() && this._list() === null && this.watch.skeleton(),
  );
  /** The list did not come in time: the panel says so and offers to try again (never an endless shimmer). */
  readonly failed = computed(
    () => this.host.currentAccount() && this._list() === null && this.watch.timedOut(),
  );

  /** A reading left: only the first one has a waiting shape and a deadline. */
  expect(): void {
    if (this._list() === null) this.watch.begin();
  }

  /** The screen closed: the error of a reading with no answer does not stay for the next opening. */
  settle(): void {
    this.watch.done();
  }

  /** Shows the list this device kept, until the server answers. */
  restore(list: TvShortcut[] | null): void {
    this._list.set(list);
  }

  /** A list from the server (stream or reading): while an order is being sent it waits its turn. */
  receive(list: TvShortcut[]): void {
    this.watch.done();
    if (this.reorderRun) {
      this.held = list;
      return;
    }
    this.apply(list);
  }

  /** The TV or the account changed: nothing of the previous one stays. */
  forget(): void {
    this._list.set(null);
    this.watch.stop();
    this.watch.timedOut.set(false);
    this.reorderBase = null;
    this.reorderWanted = null;
    this.reorderRun = null;
    this.held = null;
  }

  /**
   * Abre o app na TV. Vale para qualquer app instalado, esteja ele fixado no controle ou não: `enabled` só decide quem
   * aparece na fileira de atalhos. Um app que saiu da TV não tem o que abrir (a API também o recusa).
   */
  async launch(shortcut: TvShortcut): Promise<boolean> {
    const epoch = this.host.begin();
    if (
      !this.host.canSend() ||
      !shortcut.installed ||
      !this.access.launch() ||
      !this.host.ready()
    ) {
      return false;
    }
    // Abrir um app usa o ADB: o sinal de presença vai antes, para o agente poder reconectar se precisar.
    this.host.sent();
    // O prazo conta desde o toque, inclusive a espera do sinal de presença.
    const done = this.slow.begin('tv');
    let asked = 0;
    try {
      if (!this.transport.carriesByPhone('launch')) await this.host.presence();
      // A TV ou a conta mudou durante a espera: o pedido iria para a escolhida depois, então não sai.
      if (!this.host.live(epoch)) return false;
      // Numerado só agora: o que o fluxo trouxe durante a espera não torna velha a falha deste pedido.
      asked = this.host.ticket();
      // Só o celular precisa saber qual é o app: a API o acha pelo atalho.
      await (this.host.byPhone()
        ? this.api.launch(shortcut.id, shortcut.package)
        : this.api.launch(shortcut.id));
      // Sem o nome do app no aviso: ele já está na tela (o atalho que a pessoa tocou).
      if (this.host.live(epoch)) {
        this.host.notify($localize`:@@tv.apps.launched:App aberto na TV.`);
      }
      return true;
    } catch (error) {
      if (this.host.live(epoch))
        this.host.failures.fail(error, asked, undefined, () => void this.launch(shortcut));
      return false;
    } finally {
      done();
    }
  }

  /**
   * Pede à TV a lista de apps de novo. `quiet` é a leitura de rotina (ao abrir o modal de apps): sem aviso nenhum, nem
   * de sucesso nem de falha, sem o fluxo da permissão do ADB, sem pedir enquanto a permissão falta e no máximo uma vez
   * a cada `quietIntervalMs` por TV. Sem `quiet` é o "Atualizar lista" da pessoa, que pede sempre.
   */
  async refresh(options: { quiet?: boolean; quietIntervalMs?: number } = {}): Promise<boolean> {
    const epoch = this.host.begin();
    if (!this.host.canSend() || !this.access.launch() || !this.host.ready()) {
      return false;
    }
    const quiet = options.quiet === true;
    const tvKey = this.selection.selected()?.id ?? '';
    const now = Date.now();
    if (quiet) {
      const last = this.shortcutsAskedAt.get(tvKey);
      const interval = options.quietIntervalMs ?? QUIET_SHORTCUTS_REFRESH_MS;
      if (this.adbPermission.needs() || (last !== undefined && now - last < interval)) return false;
    }
    this.shortcutsAskedAt.set(tvKey, now);
    const done = quiet ? undefined : this.slow.begin('tv');
    // O aceite na TV pode chegar pelo fluxo antes da resposta recusada: a prova já sai armada daqui.
    if (!quiet) this.adbPermission.arm();
    const asked = this.host.ticket();
    try {
      await this.api.refreshShortcuts();
      // A lista nova chega pelo fluxo; buscar de novo cobre o caso de o fluxo estar reconectando.
      const list = await this.api.shortcuts();
      if (!this.host.live(epoch)) return true;
      this.adbPermission.confirmed();
      this.receive(list);
      // `quiet`: a leitura feita ao abrir o modal de apps é de rotina, sem aviso de "atualizada".
      if (!options.quiet) {
        this.host.notify($localize`:@@tv.apps.refreshed:Lista de apps atualizada.`);
      }
      return true;
    } catch (error) {
      if (!this.host.live(epoch) || quiet) {
        if (!quiet) this.adbPermission.disarm();
        return false;
      }
      // Atualizar lista é o pedido da pessoa que faz a TV mostrar o aviso: aceitar lá é o próximo passo.
      const unconfirmed = () => {
        // O aviso chega uns segundos depois do toque: a TV ou a conta podem ter mudado nesse meio-tempo.
        if (!this.host.live(epoch)) return;
        this.host.failures.open({
          kind: 'unknown',
          detail: adbNoPromptMessage(),
          retry: this.host.failures.guardRetry(() => void this.refresh()),
        });
      };
      if (
        describeFailure(error).kind !== 'adb-permission' ||
        !this.adbPermission.prompted(unconfirmed)
      ) {
        this.adbPermission.disarm();
        this.host.failures.fail(error, asked, undefined, () => void this.refresh());
      }
      return false;
    } finally {
      done?.();
    }
  }

  async update(id: string, change: { customLabel?: string; enabled?: boolean }): Promise<boolean> {
    const epoch = this.host.begin();
    if (!this.access.editShortcuts()) return false;
    if (!this.host.editable()) {
      this.host.blocked(() => void this.update(id, change));
      return false;
    }
    const done = this.slow.begin('tv');
    const asked = this.host.ticket();
    try {
      const updated = await this.api.updateShortcut(id, change);
      if (!this.host.live(epoch)) return true;
      this._list.update((list) => list?.map((item) => (item.id === id ? updated : item)) ?? list);
      return true;
    } catch (error) {
      if (this.host.live(epoch)) {
        this.host.failed(error, asked, () => void this.update(id, change));
      }
      return false;
    } finally {
      done();
    }
  }

  async reorder(ids: readonly string[]): Promise<boolean> {
    this.host.begin();
    if (!this.access.editShortcuts()) return false;
    if (!this.host.editable()) {
      this.host.blocked(() => void this.reorder(ids));
      return false;
    }
    const current = this._list();
    const next = current ? withOrder(current, ids) : null;
    if (!current || !next) return false;

    this.reorderBase ??= current;
    this.reorderWanted = [...ids];
    this.apply(next);
    this.reorderRun ??= this.runReorder();
    return this.reorderRun;
  }

  private async runReorder(): Promise<boolean> {
    const epoch = this.host.begin();
    const done = this.slow.begin('tv');
    let sent: readonly string[] = [];
    try {
      while (this.reorderWanted) {
        const ids = this.reorderWanted;
        sent = ids;
        this.reorderWanted = null;
        const confirmedNow = await this.api.reorderShortcuts(ids);
        // The TV changed meanwhile: the confirmed order is of the other one, and `forget` already cleared this state.
        if (!this.host.live(epoch)) return false;
        this.reorderBase = confirmedNow;
      }
      // All confirmed: the list the server returned (renumbered by it) is the one that counts. Nothing is awaited from here
      // to the end, so no new request gets in between.
      const confirmed = this.reorderBase;
      const held = this.held;
      this.reorderBase = null;
      this.held = null;
      if (confirmed) this.apply(confirmed);
      // What came during the request only matters if it differs from what was just confirmed (another change, by the agent
      // or by the owner, crossed with it): then the right list is read again.
      if (confirmed && held && !sameShortcuts(held, confirmed)) void this.resync();
      return true;
    } catch (error) {
      if (!this.host.live(epoch)) return false;
      const base = this.reorderBase;
      this.reorderBase = null;
      this.reorderWanted = null;
      this.held = null;
      if (base) this.apply(base);
      this.host.reorderFailed(error, sent);
      void this.resync();
      return false;
    } finally {
      done();
      // After a change of TV `reorderRun` is of another run (or of none): only the run of the current TV clears it.
      if (this.host.live(epoch)) this.reorderRun = null;
    }
  }

  private async resync(): Promise<void> {
    const epoch = this.host.begin();
    if (!this.host.editable()) return;
    try {
      const list = await this.api.shortcuts();
      if (this.host.live(epoch)) this.receive(list);
    } catch {
      // No network now: the stream or the next reading brings the right list.
    }
  }

  private apply(list: TvShortcut[]): void {
    const next = this.keepKnownIcons(list);
    this._list.set(next);
    this.host.save(next);
  }

  /**
   * A list without the icon of an app the TV had already sent (busy TV, partial reading) does not erase it from the screen:
   * the shortcut would show an initial instead of the logo of an installed app. A new icon from the TV always counts.
   */
  private keepKnownIcons(list: TvShortcut[]): TvShortcut[] {
    const current = this._list();
    if (!current) return list;
    const icons = new Map(
      current.filter((item) => item.iconDataUri).map((item) => [item.id, item] as const),
    );
    if (icons.size === 0) return list;
    return list.map((item) => {
      const known = icons.get(item.id);
      return item.iconDataUri || !known || known.package !== item.package
        ? item
        : { ...item, iconDataUri: known.iconDataUri };
    });
  }
}

/** Both lists say the same, shortcut by shortcut and in the same order. */
function sameShortcuts(a: readonly TvShortcut[], b: readonly TvShortcut[]): boolean {
  return (
    a.length === b.length &&
    a.every((item, index) => {
      const other = b[index];
      return (
        item.id === other.id &&
        item.position === other.position &&
        item.enabled === other.enabled &&
        item.installed === other.installed &&
        item.customLabel === other.customLabel &&
        item.tvLabel === other.tvLabel &&
        item.iconDataUri === other.iconDataUri
      );
    })
  );
}
