import { HttpErrorResponse } from '@angular/common/http';
import { computed, signal } from '@angular/core';
import { vi } from 'vitest';
import {
  FILES_BLOCK_BYTES,
  FILES_FLAG,
  FilesBlockReceiver,
  ackFrame,
  blockFrames,
  digestOf,
  parseFilesFrame,
  type FilesFrame,
} from '../../../core/direct/files-frames';
import { FilesCut, type FilesPipe } from '../../../core/direct/files-transfer';
import type { PcFilesProgress, PcInboxFile } from './pc-files';
import type {
  PcFilesApi,
  PcFilesChange,
  PcFilesFolder,
  PcFilesGet,
  PcFilesItem,
  PcFilesPage,
  PcFilesPut,
  PcFilesRoot,
} from './pc-files-api';
import type { PcFilesTrouble } from './pc-files-trouble';

type Bytes = Uint8Array<ArrayBuffer>;

export const BLOCK = FILES_BLOCK_BYTES;

/** A file whose every byte depends on its place: a block out of place never passes. */
export function patterned(size: number): Bytes {
  return Uint8Array.from({ length: size }, (_, index) => (index * 7 + (index >> 12)) % 256);
}

export function phoneFile(name: string, data: Bytes): File {
  return new File([data], name);
}

interface Part {
  readonly name: string;
  readonly data: Bytes;
  readonly size: number;
  offset: number;
}

/**
 * The PC of the tests of the files: answers the control calls as the API does and moves real frames through its channel,
 * as the agent does. Nothing here is a mock of the protocol: a wrong frame closes the channel.
 */
export class FakeFilesPc {
  /** The control calls and the openings of the channel, in order. */
  readonly calls: string[] = [];
  readonly folder = new Map<string, Bytes>();
  readonly parts = new Map<string, Part>();
  readonly links: FakeFilesLink[] = [];
  /** The next control calls fail with these, one each. */
  readonly failures: unknown[] = [];
  /** The next openings of the channel fail with these, one each. */
  readonly closedDoors: unknown[] = [];
  /** The channel drops when the PC would confirm this many bytes, once each. */
  readonly cuts: number[] = [];
  current: { readonly kind: 'put' | 'get'; readonly id: string } | null = null;
  /** The folders the PC publishes. */
  roots: PcFilesRoot[] = [{ id: 'inbox', label: 'Arquivos recebidos' }];

  private begin(call: string): void {
    this.calls.push(call);
    if (this.failures.length > 0) throw this.failures.shift();
  }

  readonly api = {
    roots: vi.fn(async () => {
      this.begin('roots');
      return { roots: this.roots, at: '' };
    }),
    list: vi.fn(async () => {
      this.begin('list');
      const items = [...this.folder].map(([name, data]) => ({
        name,
        kind: 'file',
        size: data.length,
        modifiedAt: '',
        onPc: true,
      }));
      return { folder: { root: 'inbox', path: [] as string[] }, items, at: '' };
    }),
    put: vi.fn(async (request: PcFilesPut) => {
      this.begin(`put ${request.name}`);
      const { transferId: id, name, size } = request;
      const part = this.parts.get(id) ?? { name, size, data: new Uint8Array(size), offset: 0 };
      this.parts.set(id, part);
      if (part.offset === size) this.folder.set(name, part.data);
      else this.current = { kind: 'put', id };
      return { offset: part.offset };
    }),
    get: vi.fn(async (request: PcFilesGet) => {
      this.begin(`get ${request.name} ${request.offset}`);
      const data = this.folder.get(request.name)!;
      const { transferId: id, name, offset } = request;
      this.parts.set(id, { name, data, size: data.length, offset });
      this.current = { kind: 'get', id };
      return { offset, size: data.length };
    }),
    confirm: vi.fn<PcFilesApi['confirm']>(() => Promise.resolve()),
    cancel: vi.fn(async (id: string, pc: string | null) => {
      this.calls.push(`cancel ${this.parts.get(id)?.name} ${pc}`);
      this.parts.delete(id);
    }),
  };

  readonly channel = {
    open: vi.fn(async (parent: string, signal: AbortSignal) => {
      this.calls.push(`open ${parent}`);
      if (this.closedDoors.length > 0) throw this.closedDoors.shift();
      const link = new FakeFilesLink(parent, this);
      signal.addEventListener('abort', () => link.close());
      this.links.push(link);
      return link;
    }),
  };
}

/** The open channel with the PC at the other end. */
export class FakeFilesLink implements FilesPipe {
  alive = true;
  private end: () => void = () => undefined;
  readonly closed = new Promise<void>((resolve) => (this.end = resolve));
  private listener: ((data: unknown) => void) | null = null;
  private backlog: unknown[] = [];
  private receiver: { readonly id: string; readonly blocks: FilesBlockReceiver } | null = null;
  private turn = Promise.resolve();
  private fed = '';

  constructor(
    readonly parent: string,
    private readonly pc: FakeFilesPc,
  ) {
    this.feed();
  }

  send(message: Bytes): Promise<void> {
    if (!this.alive) return Promise.reject(new FilesCut());
    const frame = parseFilesFrame(message.slice().buffer);
    this.turn = this.turn.then(() => this.hear(frame)).catch(() => this.close());
    return Promise.resolve();
  }

  listen(listener: ((data: unknown) => void) | null): void {
    this.listener = listener;
    if (!listener) return;
    for (const data of this.backlog.splice(0)) listener(data);
    this.feed();
  }

  close(): void {
    this.alive = false;
    this.end();
  }

  private reply(message: Bytes): void {
    if (this.listener) this.listener(message.slice().buffer);
    else this.backlog.push(message.slice().buffer);
  }

  /** The block the phone waits for, when the file goes to it. */
  private feed(): void {
    const { current } = this.pc;
    if (current?.kind !== 'get') return;
    this.turn = this.turn.then(async () => {
      const part = this.pc.parts.get(current.id);
      if (!part || part.offset >= part.size) return;
      const { offset } = part;
      // The agent sends a block once in each channel.
      const place = `${current.id}@${offset}`;
      if (this.fed === place) return;
      this.fed = place;
      const data = part.data.slice(offset, offset + BLOCK);
      const block = { offset, data, digest: await digestOf(data) };
      for (const message of blockFrames(current.id, block)) this.reply(message);
    });
  }

  private async hear(frame: FilesFrame): Promise<void> {
    if (!this.alive) return;
    const part = this.pc.parts.get(frame.transfer);
    if (!part) return;
    if (frame.flags === FILES_FLAG.ack) {
      part.offset = frame.offset;
      if (this.cutAt(frame.offset)) this.close();
      else this.feed();
      return;
    }
    if (this.receiver?.id !== frame.transfer) {
      const blocks = new FilesBlockReceiver(part.size, part.offset);
      this.receiver = { id: frame.transfer, blocks };
    }
    const block = this.receiver.blocks.feed(frame);
    if (!block) return;
    part.data.set(block.data, block.offset);
    part.offset = block.offset + block.data.length;
    if (part.offset === part.size) this.pc.folder.set(part.name, part.data);
    if (this.cutAt(part.offset)) this.close();
    else this.reply(ackFrame(frame.transfer, part.offset));
  }

  private cutAt(offset: number): boolean {
    const index = this.pc.cuts.indexOf(offset);
    if (index < 0) return false;
    this.pc.cuts.splice(index, 1);
    return true;
  }
}

/** What the API answers when it refuses. */
export function apiProblem(status: number, kind: string, extra: Record<string, unknown> = {}) {
  return new HttpErrorResponse({
    status,
    error: { type: `https://example.com/problems/${kind}`, status, ...extra },
  });
}
export const refusedBy = (reason: string, extra: Record<string, unknown> = {}) =>
  apiProblem(409, 'pc-files-refused', { reason, ...extra });
export const noAnswer = () => new HttpErrorResponse({ status: 0 });
export const tooLate = () => apiProblem(504, 'agent-timeout');

/** Resolved by the test: a request that the PC is still working on. */
export function held<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => ((resolve = yes), (reject = no)));
  return { promise, resolve, reject };
}

export const fileItem = (name: string, size = 1, onPc = true): PcFilesItem => ({
  name,
  size,
  onPc,
  kind: 'file',
  modifiedAt: '2026-12-01T12:00:00Z',
});
export const folderItem = (name: string): PcFilesItem => ({ ...fileItem(name, 0), kind: 'folder' });

/** The folders of a PC, by address (`docs/a/b`), and what was asked of them. A page has at most `pageSize` items. */
export class FakeFolders {
  roots: PcFilesRoot[] = [
    { id: 'inbox', label: 'Arquivos recebidos' },
    { id: 'docs', label: 'Documentos' },
  ];
  readonly items = new Map<string, PcFilesItem[]>();
  readonly lists: string[] = [];
  readonly changes: PcFilesChange[] = [];
  readonly cancelled: string[] = [];
  /** The next lists, or changes, answer this first, one each. */
  readonly listAnswers: (() => Promise<unknown>)[] = [];
  readonly changeAnswers: (() => Promise<unknown>)[] = [];
  readonly cancelAnswers: (() => Promise<unknown>)[] = [];
  pageSize = 100;

  readonly api = {
    roots: vi.fn(async () => ({ roots: this.roots, at: '' })),
    list: vi.fn(
      async (
        folder: PcFilesFolder,
        _order: string,
        cursor: string | null = null,
      ): Promise<PcFilesPage> => {
        const at = [folder.root, ...folder.path].join('/');
        this.lists.push(cursor === null ? at : `${at}@${cursor}`);
        await this.listAnswers.shift()?.();
        const all = this.items.get(at) ?? [];
        const from = Number(cursor ?? 0);
        const to = from + this.pageSize;
        return {
          folder: { root: folder.root, path: [...folder.path] },
          items: all.slice(from, to),
          at: '',
          ...(to < all.length ? { cursor: String(to) } : {}),
        };
      },
    ),
    change: vi.fn(async (change: PcFilesChange) => {
      this.changes.push(change);
      await this.changeAnswers.shift()?.();
    }),
    cancel: vi.fn(async (id: string) => {
      this.cancelled.push(id);
      await this.cancelAnswers.shift()?.();
    }),
  };
}

/** The double of `PcFiles` for the tests of the screen. */
export function createFakePcFiles() {
  const progress = signal<PcFilesProgress | null>(null);
  return {
    progress,
    busy: computed(() => progress() !== null),
    door: signal<PcFilesTrouble | null>(null),
    told: signal<PcFilesTrouble | null>(null),
    allowed: signal(true),
    manages: signal(false),
    roots: signal<readonly PcFilesRoot[] | null>(null),
    landed: signal<readonly PcFilesFolder[]>([]),
    notice: signal<string | null>(null),
    failures: signal<readonly string[]>([]),
    inbox: signal<readonly PcInboxFile[] | null>(null),
    listing: signal(false),
    ready: signal<readonly File[]>([]),
    receiveLimit: 200 * BLOCK,
    needsConfirmation: vi.fn<(files: readonly { size: number }[]) => boolean>(() => false),
    tooLarge: vi.fn<(size: number) => string | null>(() => 'Passa do limite de 200 MB.'),
    send: vi.fn<(files: readonly File[], folder?: PcFilesFolder) => void>(),
    bring: vi.fn<(file: PcInboxFile) => void>(),
    bringAll: vi.fn<(files: readonly PcInboxFile[], folder?: PcFilesFolder) => void>(),
    save: vi.fn<(file: File) => Promise<void>>(() => Promise.resolve()),
    list: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    retry: vi.fn<() => void>(),
    cancel: vi.fn<() => void>(),
    clear: vi.fn<() => void>(),
  };
}
