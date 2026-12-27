import type { FilesLink } from '../../../core/direct/files-channel';
import { PC_INBOX, sameFolder, type PcFilesFolder, type PcFilesRoot } from './pc-files-api';

export interface PcFilesProgress {
  readonly name: string;
  readonly percent: number;
  readonly position: number;
  readonly total: number;
  /** The connection dropped and the transfer is on its way back. */
  readonly cut: boolean;
}

export interface Item {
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
export interface Run {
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

export function itemOf(
  name: string,
  size: number,
  folder: PcFilesFolder,
  source: Blob | null,
): Item {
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

export function reset(item: Item): void {
  item.done = 0;
  item.received = [];
}

export function failureLine(name: string, reason: string): string {
  return `${name}: ${reason}`;
}

export function progressOf(run: Run, cut: boolean): PcFilesProgress {
  const item = run.items[run.index];
  const { name, size, saved } = item;
  return {
    name: saved === undefined ? name : $localize`:@@pc.files.saving:Salvando ${name}:name:`,
    percent: size === 0 ? 0 : Math.floor(((saved ?? item.done) / size) * 100),
    position: run.index + 1,
    total: run.items.length,
    cut,
  };
}

/** The line that ends a run which sent files. */
export function sentTo(
  folders: readonly PcFilesFolder[],
  roots: readonly PcFilesRoot[] | null,
): string {
  const [first] = folders;
  if (!folders.every((folder) => sameFolder(folder, first))) {
    return $localize`:@@pc.files.sent-many:Enviado para o PC.`;
  }
  if (sameFolder(first, PC_INBOX)) {
    return $localize`:@@pc.files.sent:Enviado para Downloads > uniover.`;
  }
  const root = roots?.find(({ id }) => id === first.root)?.label ?? '';
  const name = first.path.at(-1) ?? root;
  return $localize`:@@pc.files.sent-to:Enviado para ${name}:folder:.`;
}
