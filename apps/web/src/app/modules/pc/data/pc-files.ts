import {
  Injectable,
  InjectionToken,
  Injector,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { DirectChannel, PC_RTC_FACTORY } from '../../../core/direct/direct-channel';
import { FilesChannel, type FilesLink } from '../../../core/direct/files-channel';
import { FilesCancelled, receiveFile, sendFile } from '../../../core/direct/files-transfer';
import { PcChoice } from '../../../core/direct/pc-choice';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { registerUnsavedWork } from '../../../core/pwa/unsaved-work';
import { SessionState } from '../../../core/session/session-state';
import { pcFailureOf } from './pc-failure';
import {
  PC_INBOX,
  PcFilesApi,
  sameFolder,
  type PcFilesFolder,
  type PcFilesRoot,
} from './pc-files-api';
import { PcFilesDelivery, saveTrouble, typeOfName } from './pc-files-deliver';
import {
  PcFilesError,
  channelTrouble,
  fileSize,
  filesForbidden,
  noDirectChannel,
  troubleOf,
  type PcFilesTrouble,
} from './pc-files-trouble';
import { PC_FILES_PERMISSION } from './pc-types';

const MB = 1024 * 1024;

export interface PcFilesLimits {
  /** The largest file brought to the phone: until it is handed over, it is all here. */
  readonly receiveBytes: number;
  /** Sending more than this at once asks first. */
  readonly confirmCount: number;
  readonly confirmBytes: number;
  /** How many of the received files of the PC the list shows. */
  readonly inboxItems: number;
  /** Waits before each new try after a cut; when they run out the reason is told and the person decides. */
  readonly retryMs: readonly number[];
  /** How long a transfer waits for the control channel, which opens by itself. */
  readonly channelWaitMs: number;
  /** What one change may carry; a larger one goes in parts. */
  readonly changeNames: number;
  readonly changeBytes: number;
  /** Waits before asking again about something the PC has not ended; when they run out the person is told. */
  readonly changeRetryMs: readonly number[];
  /** Waits before each new reading of a folder with the connection gone; the last one repeats. */
  readonly lostRetryMs: readonly number[];
  /** How often, and for how long, the page asks whether the owner said yes on the PC. */
  readonly approvalPollMs: number;
  readonly approvalPolls: number;
}

export const PC_FILES_LIMITS = new InjectionToken<PcFilesLimits>('PC_FILES_LIMITS', {
  providedIn: 'root',
  factory: () => ({
    receiveBytes: 200 * MB,
    confirmCount: 20,
    confirmBytes: 500 * MB,
    inboxItems: 10,
    retryMs: [500, 2_000, 5_000],
    channelWaitMs: 20_000,
    changeNames: 100,
    changeBytes: 60 * 1024,
    changeRetryMs: [1_000, 2_000, 5_000, 10_000, 20_000, 30_000, 30_000, 30_000, 30_000, 30_000],
    lostRetryMs: [1_000, 2_000, 5_000, 10_000],
    approvalPollMs: 3_000,
    approvalPolls: 40,
  }),
});

/**
 * How long the session of files lasts with no request (the default of the API). Past it a cancel would only ask for the
 * passkey: the PC throws the part away by itself.
 */
export const PC_FILES_SESSION_MS = 15 * 60_000;

/** A file of the inbox of the PC. */
export interface PcInboxFile {
  readonly name: string;
  readonly size: number;
  /** False when it is only in the cloud: the PC does not send it. */
  readonly onPc: boolean;
}

export interface PcFilesProgress {
  readonly name: string;
  readonly percent: number;
  readonly position: number;
  readonly total: number;
  /** The connection dropped and the transfer is on its way back. */
  readonly cut: boolean;
}

interface Item {
  readonly id: string;
  readonly name: string;
  /** Where it goes, or where it comes from, on the PC. */
  readonly folder: PcFilesFolder;
  size: number;
  /** What to send; `null` for a file that comes from the PC. */
  readonly source: Blob | null;
  received: Blob[];
  /** Kept and checked at the other end. */
  done: number;
  /** The PC may have something of it. */
  begun: boolean;
  /** How much of it the phone wrote, once it tells. */
  saved?: number;
}

/** The files picked together, plus the ones added before they ended. */
interface Run {
  readonly items: Item[];
  index: number;
  readonly abort: AbortController;
  readonly account: string | null;
  readonly pc: string | null;
  link: FilesLink | null;
  /** The session of files was opened by the first control call. */
  session: boolean;
  /** The folder of each file sent. */
  readonly sent: PcFilesFolder[];
}

/** The name cannot exist on Windows: the phone allows more than the PC does. */
const REFUSED_CHARS = /[\\/:*?"<>|\p{Cc}]/gu;
const RESERVED = /^(con(in\$|out\$)?|prn|aux|nul|(com|lpt)[0-9¹²³]) *(\.|$)/i;
const MAX_NAME = 255;

/** The closest name the PC accepts. The extension stays: it is what opens the file there. */
export function nameForPc(name: string): string {
  let clean = name
    .normalize('NFC')
    .replace(REFUSED_CHARS, '_')
    .replace(/[. ]+$/, '');
  if (clean === '') clean = '_';
  if (RESERVED.test(clean)) clean = `_${clean}`;
  if (clean.length <= MAX_NAME) return clean;
  const dot = clean.lastIndexOf('.');
  const extension = dot > 0 && clean.length - dot <= 20 ? clean.slice(dot) : '';
  // Half of a surrogate pair is not a character.
  return clean.slice(0, MAX_NAME - extension.length).replace(/[\ud800-\udbff]$/, '') + extension;
}

/**
 * The files between this phone and the PC, one at a time and in the order they were asked for. It lives as long as the
 * app, so a transfer goes on with the sheet closed. The API opens the session of files (with the passkey) and accepts each
 * transfer; the bytes only go through the direct channel. After a cut the transfer begins again with the same identifier,
 * from what the other end already has.
 *
 * No name, path or content leaves the memory of this page: nothing is stored, logged or sent to the telemetry.
 */
@Injectable({ providedIn: 'root' })
export class PcFiles {
  private readonly api = inject(PcFilesApi);
  private readonly channel = inject(FilesChannel);
  private readonly direct = inject(DirectChannel);
  private readonly delivery = inject(PcFilesDelivery);
  private readonly availability = inject(PcAvailability);
  private readonly choice = inject(PcChoice);
  private readonly session = inject(SessionState);
  private readonly injector = inject(Injector);
  private readonly hasRtc = inject(PC_RTC_FACTORY) !== null;
  readonly limits = inject(PC_FILES_LIMITS);

  private run: Run | null = null;
  /** The previous run lets the PC and the channel go before the next one begins. */
  private tail: Promise<void> = Promise.resolve();
  private readonly moving = signal<PcFilesProgress | null>(null);
  private readonly trouble = signal<PcFilesTrouble | null>(null);
  private resume: (() => void) | null = null;
  /** On their way to the phone from a tap: a second one does not save them twice. */
  private readonly saving = new Set<File>();
  /** The list was refused: asking again reads it. */
  private listWanted = false;
  private lastControlAt = 0;

  /** The folders the PC publishes, once some request needed them; `null` until then. */
  private readonly published = signal<readonly PcFilesRoot[] | null>(null);
  private readonly arrivals = signal<readonly PcFilesFolder[]>([]);

  readonly roots = this.published.asReadonly();
  /** The PC offers folders besides the one of the received files. */
  readonly manages = computed(() => this.roots()?.some(({ id }) => id !== PC_INBOX.root) ?? false);
  /** The folders that got files in the last run: a new list each time. */
  readonly landed = this.arrivals.asReadonly();
  readonly allowed = computed(() => this.session.permissions().includes(PC_FILES_PERMISSION));
  /** Why the last transfer or list stopped, without what is only known to be missing for the next one. */
  readonly told = this.trouble.asReadonly();
  readonly progress = this.moving.asReadonly();
  readonly busy = computed(() => this.moving() !== null);
  /** The last run ended with this. */
  readonly notice = signal<string | null>(null);
  /** Why each file that failed did not go through, for the screen. */
  readonly failures = signal<readonly string[]>([]);
  readonly inbox = signal<readonly PcInboxFile[] | null>(null);
  readonly listing = signal(false);
  /** Files already here that the system only takes from a new tap. */
  readonly ready = signal<readonly File[]>([]);

  /** Why nothing can be done now, or `null`. The account and the channel come first: they are known without asking. */
  readonly door = computed<PcFilesTrouble | null>(() => {
    if (!this.allowed()) return filesForbidden();
    if (!this.hasRtc) return noDirectChannel();
    const told = this.trouble();
    if (told || this.busy()) return told;
    const cause = this.direct.pcOpenFailure();
    return cause !== null && this.direct.pcSessionId() === null ? channelTrouble(cause) : null;
  });

  /** The largest file this phone can receive. */
  readonly receiveLimit = Math.min(this.limits.receiveBytes, this.delivery.maxBytes);

  constructor() {
    registerUnsavedWork(() => this.busy() || this.ready().length > 0, 'live');
    // Runs while the previous PC still gets the requests.
    this.choice.onLeave(() => this.forget());
    let account = this.session.accountId();
    effect(() => {
      const now = this.session.accountId();
      if (now === account) return;
      account = now;
      untracked(() => {
        this.forget();
        this.ready.set([]);
      });
    });
  }

  /** More than the person may have meant to send at once. */
  needsConfirmation(files: readonly { readonly size: number }[]): boolean {
    const bytes = files.reduce((total, file) => total + file.size, 0);
    return files.length > this.limits.confirmCount || bytes > this.limits.confirmBytes;
  }

  send(files: readonly File[], folder: PcFilesFolder = PC_INBOX): void {
    this.enqueue(files.map((file) => itemOf(nameForPc(file.name), file.size, folder, file)));
  }

  /** Too large for this phone, counting what is already here waiting to be saved. */
  tooLarge(size: number): string | null {
    if (size > this.receiveLimit) {
      return $localize`:@@pc.files.limit:Passa do limite de ${fileSize(this.receiveLimit)}:limit:.`;
    }
    const held = this.ready().reduce((total, file) => total + file.size, 0);
    return held + size > this.receiveLimit
      ? $localize`:@@pc.files.limit-held:salve antes o que já chegou.`
      : null;
  }

  bring(file: PcInboxFile, folder: PcFilesFolder = PC_INBOX): void {
    this.bringAll([file], folder);
  }

  /** One after the other. The ones this phone cannot take are told, and the others come. */
  bringAll(files: readonly PcInboxFile[], folder: PcFilesFolder = PC_INBOX): void {
    const refused: string[] = [];
    const items: Item[] = [];
    for (const { name, size } of files) {
      const reason = this.delivery.refusal(name) ?? this.tooLarge(size);
      if (reason === null) items.push(itemOf(name, size, folder, null));
      else refused.push(failureLine(name, reason));
    }
    this.enqueue(items);
    if (refused.length > 0) this.failures.set(refused);
  }

  /** A tap on a file that already arrived. */
  async save(file: File): Promise<void> {
    if (this.saving.has(file)) return;
    this.saving.add(file);
    const line = failureLine(file.name, saveTrouble(null).text);
    this.failures.update((lines) => lines.filter((other) => other !== line));
    try {
      if (await this.delivery.deliver(file)) {
        this.ready.update((files) => files.filter((other) => other !== file));
      }
    } catch {
      // It stays in the list, with its button.
      this.failures.update((lines) => [...lines, line]);
    } finally {
      this.saving.delete(file);
    }
  }

  /** The last files the PC received, the newest first. */
  async list(): Promise<void> {
    if (this.listing()) return;
    const scope = this.choice.scope();
    this.listing.set(true);
    this.listWanted = true;
    try {
      const page = await this.control(() => this.api.list(PC_INBOX, 'recent'));
      if (this.choice.scope() !== scope) return;
      this.listWanted = false;
      this.inbox.set(
        page.items
          .filter((item) => item.kind === 'file')
          .slice(0, this.limits.inboxItems)
          .map(({ name, size, onPc }) => ({ name, size: Number(size), onPc })),
      );
      // The PC has just answered this login: asking for its folders brings no question about the passkey.
      if (this.roots() === null) void this.readRoots().catch(() => undefined);
    } catch (error) {
      if (this.choice.scope() !== scope) return;
      const { kind, text } = troubleOf(error);
      this.trouble.set({
        kind: kind === 'closed' ? kind : 'person',
        // The text about one file does not fit the folder.
        text: kind === 'file' ? pcFailureOf(null).message : text,
      });
    } finally {
      this.listing.set(false);
    }
  }

  /** The folders the PC publishes now. */
  async readRoots(): Promise<readonly PcFilesRoot[]> {
    const scope = this.choice.scope();
    const { roots } = await this.control(() => this.api.roots());
    if (this.choice.scope() === scope) this.published.set(roots);
    return roots;
  }

  /** The person asks again, after doing what the line said. */
  retry(): void {
    this.trouble.set(null);
    if (this.direct.pcSessionId() === null) this.direct.retryNow();
    this.resume?.();
    if (this.listWanted) void this.list();
  }

  /** The person saw how it ended. A transfer on the way keeps its line. */
  clear(): void {
    if (this.busy()) return;
    this.trouble.set(null);
    this.notice.set(null);
    this.failures.set([]);
    this.listWanted = false;
  }

  /** Gives up the file on the way and the ones waiting. */
  cancel(): void {
    const run = this.run;
    this.run = null;
    this.moving.set(null);
    this.trouble.set(null);
    this.listWanted = false;
    run?.abort.abort();
  }

  /** The transfers and the list were about a PC, or an account, that is no longer in use. */
  private forget(): void {
    this.cancel();
    this.clear();
    this.inbox.set(null);
    this.published.set(null);
  }

  // ---- the queue -------------------------------------------------------------------------------

  private enqueue(items: readonly Item[]): void {
    if (items.length === 0) return;
    this.notice.set(null);
    if (this.run) {
      this.run.items.push(...items);
      this.show(this.run);
      return;
    }
    this.failures.set([]);
    this.trouble.set(null);
    const run: Run = {
      items: [...items],
      index: 0,
      abort: new AbortController(),
      account: this.session.accountId(),
      pc: this.availability.inUse(),
      link: null,
      session: false,
      sent: [],
    };
    this.run = run;
    this.show(run);
    this.tail = this.tail.then(() => this.perform(run));
  }

  private async perform(run: Run): Promise<void> {
    const { signal: gone } = run.abort;
    for (; run.index < run.items.length && !gone.aborted; run.index++) {
      const item = run.items[run.index];
      this.show(run);
      try {
        await this.move(run, item);
        if (item.source) run.sent.push(item.folder);
        else await this.arrived(run, item);
      } catch (error) {
        this.dropOnPc(run, item);
        if (gone.aborted) break;
        const line = failureLine(item.name, troubleOf(error).text);
        this.failures.update((lines) => [...lines, line]);
      }
    }
    run.link?.close();
    if (run.sent.length > 0) this.arrivals.set([...run.sent]);
    if (gone.aborted) return;
    this.run = null;
    this.moving.set(null);
    if (run.sent.length > 0) {
      this.notice.set(this.sentTo(run.sent));
      const received = run.sent.some((folder) => sameFolder(folder, PC_INBOX));
      if (received && this.inbox() !== null) void this.list();
    }
  }

  private sentTo(folders: readonly PcFilesFolder[]): string {
    const [first] = folders;
    if (!folders.every((folder) => sameFolder(folder, first))) {
      return $localize`:@@pc.files.sent-many:Enviado para o PC.`;
    }
    if (sameFolder(first, PC_INBOX)) {
      return $localize`:@@pc.files.sent:Enviado para Downloads > uniover.`;
    }
    const root = this.roots()?.find(({ id }) => id === first.root)?.label ?? '';
    const name = first.path.at(-1) ?? root;
    return $localize`:@@pc.files.sent-to:Enviado para ${name}:folder:.`;
  }

  /** One file to its end, over as many channels as it takes. Rejects when only this file cannot go on. */
  private async move(run: Run, item: Item): Promise<void> {
    let tries = 0;
    for (;;) {
      const before = item.done;
      try {
        await this.attempt(run, item);
        this.show(run);
        return;
      } catch (error) {
        run.link?.close();
        run.link = null;
        if (run.abort.signal.aborted) throw error;
        const trouble = troubleOf(error);
        if (trouble.kind === 'file') throw error;
        if (trouble.kind === 'closed') {
          this.cancel();
          this.trouble.set(trouble);
          throw error;
        }
        if (trouble.kind === 'restart') reset(item);
        else if (item.done > before) tries = 0;
        const wait = this.limits.retryMs[tries++];
        if (trouble.kind !== 'person' && wait !== undefined) {
          this.show(run, true);
          await this.pause(run, wait);
        } else {
          // Without the control channel, its return is enough to go on.
          const away = this.direct.pcSessionId() === null;
          await this.askPerson(run, trouble, () => away && this.direct.pcSessionId() !== null);
          tries = 0;
        }
        this.show(run);
      }
    }
  }

  private async attempt(run: Run, item: Item): Promise<void> {
    const parent = await this.controlChannel(run);
    const { signal: gone } = run.abort;
    const check = () => {
      if (gone.aborted) throw new FilesCancelled();
    };
    // The passkey comes with the first control call, before anything is offered to the PC.
    if (!run.session) {
      await this.readRoots();
      run.session = true;
      check();
    }
    const request = { transferId: item.id, folder: item.folder, name: item.name };
    item.begun = true;
    if (item.source) {
      const { size } = item;
      const ready = await this.control(() => this.api.put({ ...request, size }));
      item.done = ready.offset;
    } else {
      const ready = await this.control(() => this.api.get({ ...request, offset: item.done }));
      if (ready.offset !== item.done) reset(item);
      if (ready.size !== item.size) {
        item.size = ready.size;
        // It grew since the list: the limit still comes before the first byte.
        const refused = this.tooLarge(item.size);
        if (refused !== null) throw new PcFilesError({ kind: 'file', text: refused });
      }
    }
    check();
    this.show(run);
    // Empty, or already whole: nothing goes through the channel.
    if (item.done >= item.size) return;
    if (!run.link?.alive || run.link.parent !== parent) {
      run.link?.close();
      run.link = await this.channel.open(parent, gone);
    }
    check();
    const options = {
      transfer: item.id,
      size: item.size,
      offset: item.done,
      signal: gone,
      progress: (bytes: number) => {
        item.done = bytes;
        this.show(run);
      },
    };
    if (item.source) await sendFile(run.link, item.source, options);
    else await receiveFile(run.link, (block) => item.received.push(new Blob([block])), options);
  }

  /** The bytes stay here until the phone has the file: trying again asks nothing of the PC. */
  private async arrived(run: Run, item: Item): Promise<void> {
    const file = new File(item.received, item.name, { type: typeOfName(item.name) });
    item.received = [];
    item.begun = false;
    const { signal } = run.abort;
    const progress = (bytes: number) => {
      item.saved = bytes;
      this.show(run);
    };
    for (;;) {
      try {
        const saved = await this.delivery.deliver(file, { signal, progress });
        if (!saved) this.ready.update((files) => [...files, file]);
        return;
      } catch (error) {
        if (signal.aborted) throw error;
        await this.askPerson(run, saveTrouble(error), () => false);
      }
    }
  }

  /** The PC throws away what it has of a transfer that nobody will finish. */
  private dropOnPc(run: Run, item: Item): void {
    if (!item.begun || this.session.accountId() !== run.account) return;
    if (Date.now() - this.lastControlAt >= PC_FILES_SESSION_MS) return;
    void this.api.cancel(item.id, run.pc).catch(() => undefined);
  }

  /** A request about files that the PC answered keeps the session of files open. */
  async control<T>(call: () => Promise<T>): Promise<T> {
    const answer = await call();
    this.lastControlAt = Date.now();
    return answer;
  }

  // ---- waiting ---------------------------------------------------------------------------------

  /** The control channel the files hang from, once it is open and not being replaced. */
  private async controlChannel(run: Run): Promise<string> {
    const open = () => (this.direct.renewing() ? null : this.direct.pcSessionId());
    if (open() === null) {
      const settled = () => open() !== null || this.direct.pcOpenFailure() !== null;
      await this.pause(run, this.limits.channelWaitMs, settled);
    }
    const parent = open();
    if (parent !== null) return parent;
    // It keeps trying by itself: the transfer only tells why, and goes on when it opens.
    const { kind, text } = channelTrouble(this.direct.pcOpenFailure() ?? 'open-timeout');
    throw new PcFilesError({ kind: kind === 'closed' ? kind : 'person', text });
  }

  /** Tells why the transfer stopped and waits for the person, or until `solved` holds. */
  private async askPerson(run: Run, trouble: PcFilesTrouble, solved: () => boolean): Promise<void> {
    this.trouble.set(trouble);
    await this.pause(run, null, solved);
    this.trouble.set(null);
  }

  /** Until the time passes, `until` holds, the person asks again or gives up. */
  private pause(run: Run, ms: number | null, until: () => boolean = () => false): Promise<void> {
    const { signal: gone } = run.abort;
    return new Promise<void>((resolve, reject) => {
      const timer = ms === null ? undefined : setTimeout(() => end(resolve), ms);
      const cancelled = () => end(() => reject(new FilesCancelled()));
      const watch = effect(
        () => {
          if (until()) untracked(() => end(resolve));
        },
        { injector: this.injector },
      );
      const end = (settle: () => void) => {
        clearTimeout(timer);
        watch.destroy();
        gone.removeEventListener('abort', cancelled);
        this.resume = null;
        settle();
      };
      this.resume = () => end(resolve);
      gone.addEventListener('abort', cancelled);
      if (gone.aborted) cancelled();
    });
  }

  private show(run: Run, cut = false): void {
    if (this.run !== run) return;
    const item = run.items[run.index];
    const { name, size, saved } = item;
    this.moving.set({
      name: saved === undefined ? name : $localize`:@@pc.files.saving:Salvando ${name}:name:`,
      percent: size === 0 ? 0 : Math.floor(((saved ?? item.done) / size) * 100),
      position: run.index + 1,
      total: run.items.length,
      cut,
    });
  }
}

function itemOf(name: string, size: number, folder: PcFilesFolder, source: Blob | null): Item {
  return {
    id: crypto.randomUUID(),
    name,
    folder,
    size,
    source,
    received: [],
    done: 0,
    begun: false,
  };
}

function reset(item: Item): void {
  item.done = 0;
  item.received = [];
}

function failureLine(name: string, reason: string): string {
  return `${name}: ${reason}`;
}
