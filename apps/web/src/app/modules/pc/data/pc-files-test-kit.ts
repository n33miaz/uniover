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

  private begin(call: string): void {
    this.calls.push(call);
    if (this.failures.length > 0) throw this.failures.shift();
  }

  readonly api = {
    roots: vi.fn(async () => {
      this.begin('roots');
      return { roots: [{ id: 'inbox', label: 'Arquivos recebidos' }], at: '' };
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
    put: vi.fn(async (request: { transferId: string; name: string; size: number }) => {
      this.begin(`put ${request.name}`);
      const { transferId: id, name, size } = request;
      const part = this.parts.get(id) ?? { name, size, data: new Uint8Array(size), offset: 0 };
      this.parts.set(id, part);
      if (part.offset === size) this.folder.set(name, part.data);
      else this.current = { kind: 'put', id };
      return { offset: part.offset };
    }),
    get: vi.fn(async (request: { transferId: string; name: string; offset: number }) => {
      this.begin(`get ${request.name} ${request.offset}`);
      const data = this.folder.get(request.name)!;
      const { transferId: id, name, offset } = request;
      this.parts.set(id, { name, data, size: data.length, offset });
      this.current = { kind: 'get', id };
      return { offset, size: data.length };
    }),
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

/** The double of `PcFiles` for the tests of the screen. */
export function createFakePcFiles() {
  const progress = signal<PcFilesProgress | null>(null);
  return {
    progress,
    busy: computed(() => progress() !== null),
    door: signal<PcFilesTrouble | null>(null),
    notice: signal<string | null>(null),
    failures: signal<readonly string[]>([]),
    inbox: signal<readonly PcInboxFile[] | null>(null),
    listing: signal(false),
    ready: signal<readonly File[]>([]),
    receiveLimit: 200 * BLOCK,
    needsConfirmation: vi.fn<(files: readonly File[]) => boolean>(() => false),
    tooLarge: vi.fn<(size: number) => string | null>(() => 'Passa do limite de 200 MB.'),
    send: vi.fn<(files: readonly File[]) => void>(),
    bring: vi.fn<(file: PcInboxFile) => void>(),
    save: vi.fn<(file: File) => Promise<void>>(() => Promise.resolve()),
    list: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    retry: vi.fn<() => void>(),
    cancel: vi.fn<() => void>(),
    clear: vi.fn<() => void>(),
  };
}
