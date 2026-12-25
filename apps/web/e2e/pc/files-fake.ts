import type { Page } from '@playwright/test';
import type { PcFailure, PcMock, PcRequest } from './pc-mock';

/** A file in the folder of the PC. Its content is `size` bytes of `fill`. */
export interface PcFolderFile {
  readonly name: string;
  readonly size: number;
  readonly fill: string;
}

export interface FilesPc {
  /** What the folder has, the newest first: what the phone sends goes here too. */
  readonly folder: PcFolderFile[];
  /** The next request fails with this, once. */
  failure: PcFailure | null;
  /** Closes the channel once, when the PC would confirm this many bytes. */
  cutAt(page: Page, bytes: number): Promise<void>;
  /** From now on the PC confirms nothing, until `resume`. */
  hold(page: Page): Promise<void>;
  resume(page: Page): Promise<void>;
}

interface Transfer {
  readonly kind: 'put' | 'get';
  readonly name: string;
  readonly size: number;
  readonly fill: string;
  offset: number;
}
interface PagePc {
  readonly transfers: Record<string, Transfer>;
  current: string | null;
  cutAt: number | null;
  held: boolean;
  release: (() => void)[];
  /** Sends a file that was asked for with the channel already open. */
  follow: (id: string) => void;
}
type PageWindow = Window & { __filesPc: PagePc };

/**
 * The PC side of the files: the control routes (through `PcMock.files`) and the agent at the other end of the fake
 * `files` channel, which speaks the real frames and checks the SHA-256 of every block. Call it after `installFakeRtc`.
 */
export async function installFilesPc(page: Page, pc: PcMock): Promise<FilesPc> {
  await page.addInitScript(pageAgent);
  const fake: FilesPc = {
    folder: [],
    failure: null,
    cutAt: (at, bytes) =>
      at.evaluate((n) => {
        (window as unknown as PageWindow).__filesPc.cutAt = n;
      }, bytes),
    hold: (at) =>
      at.evaluate(() => {
        (window as unknown as PageWindow).__filesPc.held = true;
      }),
    resume: (at) =>
      at.evaluate(() => {
        const agent = (window as unknown as PageWindow).__filesPc;
        agent.held = false;
        for (const go of agent.release.splice(0)) go();
      }),
  };
  pc.files = async ({ path, body }: PcRequest) => {
    if (fake.failure) {
      const { failure } = fake;
      fake.failure = null;
      return failure;
    }
    const at = '2026-12-01T12:00:00Z';
    switch (path) {
      case '/files/roots':
        return { roots: [{ id: 'inbox', label: 'Arquivos recebidos' }], at };
      case '/files/list':
        await collect();
        return {
          folder: body?.['folder'],
          at,
          items: fake.folder.map(({ name, size }) => ({
            name,
            size,
            // `kind` of the item, not of a failure: it is inside the list.
            kind: 'file',
            modifiedAt: at,
            onPc: true,
          })),
        };
      case '/files/put': {
        const transferId = String(body?.['transferId']);
        const offset = await begin(transferId, {
          kind: 'put',
          name: String(body?.['name']),
          size: Number(body?.['size']),
          fill: '',
          offset: 0,
        });
        return { transferId, offset };
      }
      case '/files/get': {
        const transferId = String(body?.['transferId']);
        const file = fake.folder.find(({ name }) => name === body?.['name'])!;
        const offset = Number(body?.['offset']);
        await begin(transferId, { ...file, kind: 'get', offset });
        return { transferId, size: file.size, offset };
      }
      default:
        return null;
    }
  };

  /** Begins, or resumes from what the agent of the page has. */
  function begin(id: string, transfer: Transfer): Promise<number> {
    return page.evaluate(
      ({ id, transfer }) => {
        const agent = (window as unknown as PageWindow).__filesPc;
        const known = (agent.transfers[id] ??= transfer);
        if (transfer.kind === 'get') known.offset = transfer.offset;
        agent.current = id;
        if (transfer.kind === 'get') agent.follow(id);
        return known.offset;
      },
      { id, transfer },
    );
  }

  /** What arrived whole goes to the folder. */
  async function collect(): Promise<void> {
    const whole = await page.evaluate(() => {
      const { transfers } = (window as unknown as PageWindow).__filesPc;
      return Object.values(transfers).filter((t) => t.kind === 'put' && t.offset === t.size);
    });
    for (const { name, size } of whole) {
      if (!fake.folder.some((file) => file.name === name)) {
        fake.folder.unshift({ name, size, fill: '' });
      }
    }
  }
  return fake;
}

/** Runs in the page: the agent at the other end of the channel. */
function pageAgent(): void {
  interface Channel extends EventTarget {
    readyState: string;
    close(): void;
  }
  interface Side {
    ready: boolean;
    turn: Promise<void>;
    block: number[][];
  }
  const HEADER = 36;
  const BLOCK = 1024 * 1024;
  const PAYLOAD = 16 * 1024 - HEADER - 32;
  let live: { readonly channel: Channel; readonly side: Side } | null = null;
  const agent: PagePc = {
    transfers: {},
    current: null,
    cutAt: null,
    held: false,
    release: [],
    follow: (id) => {
      if (live?.channel.readyState !== 'open') return;
      const { channel, side } = live;
      side.turn = side.turn.then(() => feed(channel, id, agent.transfers[id]));
    },
  };
  (window as unknown as PageWindow).__filesPc = agent;
  const sides = new WeakMap<Channel, Side>();

  const idOf = (raw: Uint8Array) =>
    Array.from(raw.subarray(8, 24), (byte) => byte.toString(16).padStart(2, '0')).join('');
  const plain = (id: string) => id.replaceAll('-', '');

  function message(id: string, flags: number, offset: number, body: Uint8Array, tail: Uint8Array) {
    const raw = new Uint8Array(HEADER + body.length + tail.length);
    const view = new DataView(raw.buffer);
    view.setUint32(0, 0x554f4646);
    view.setUint8(4, 1);
    view.setUint8(5, flags);
    view.setUint16(6, body.length);
    for (let i = 0; i < 16; i++) raw[8 + i] = parseInt(plain(id).slice(i * 2, i * 2 + 2), 16);
    view.setUint32(24, flags === 2 ? Math.ceil(offset / BLOCK) : Math.floor(offset / BLOCK));
    view.setBigUint64(28, BigInt(offset));
    raw.set(body, HEADER);
    raw.set(tail, HEADER + body.length);
    return raw.buffer;
  }
  const reply = (channel: Channel, data: ArrayBuffer) => {
    if (channel.readyState === 'open') {
      channel.dispatchEvent(new MessageEvent('message', { data }));
    }
  };
  /** `true` when the channel closed here. */
  const cut = (channel: Channel, offset: number) => {
    if (agent.cutAt === null || offset < agent.cutAt) return false;
    agent.cutAt = null;
    channel.close();
    return true;
  };
  const allowed = () =>
    agent.held ? new Promise<void>((resolve) => agent.release.push(resolve)) : Promise.resolve();

  /** The next block of a file that goes to the phone. */
  async function feed(channel: Channel, id: string, transfer: Transfer): Promise<void> {
    await allowed();
    const data = new Uint8Array(Math.min(BLOCK, transfer.size - transfer.offset));
    if (data.length === 0) return;
    data.fill(transfer.fill.charCodeAt(0));
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    for (let at = 0; at < data.length; at += PAYLOAD) {
      const last = at + PAYLOAD >= data.length;
      const body = data.subarray(at, at + PAYLOAD);
      const tail = last ? digest : new Uint8Array();
      reply(channel, message(id, last ? 1 : 0, transfer.offset + at, body, tail));
    }
  }

  async function hear(channel: Channel, side: Side, raw: Uint8Array): Promise<void> {
    const id = Object.keys(agent.transfers).find((known) => plain(known) === idOf(raw));
    const transfer = id === undefined ? undefined : agent.transfers[id];
    if (id === undefined || !transfer) return channel.close();
    const view = new DataView(raw.buffer);
    const flags = view.getUint8(5);
    if (flags === 2) {
      transfer.offset = Number(view.getBigUint64(28));
      if (!cut(channel, transfer.offset)) await feed(channel, id, transfer);
      return;
    }
    const length = view.getUint16(6);
    side.block.push([...raw.subarray(HEADER, HEADER + length)]);
    if (flags !== 1) return;
    const data = Uint8Array.from(side.block.flat());
    side.block = [];
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    if (!digest.every((byte, i) => byte === raw[HEADER + length + i])) return channel.close();
    await allowed();
    transfer.offset += data.length;
    if (!cut(channel, transfer.offset)) {
      reply(channel, message(id, 2, transfer.offset, new Uint8Array(), new Uint8Array()));
    }
  }

  (window as unknown as Record<string, unknown>)['__rtcFiles'] = (
    channel: Channel,
    data: unknown,
  ) => {
    const side = sides.get(channel) ?? { ready: false, turn: Promise.resolve(), block: [] };
    sides.set(channel, side);
    if (!side.ready) {
      // Only the token opens it, as in the real agent.
      const auth = JSON.parse(String(data)) as { k?: string; token?: string };
      if (auth.k !== 'auth' || !auth.token) return channel.close();
      side.ready = true;
      live = { channel, side };
      const id = agent.current;
      const transfer = id === null ? undefined : agent.transfers[id];
      if (id !== null && transfer?.kind === 'get') {
        side.turn = side.turn.then(() => feed(channel, id, transfer));
      }
      return;
    }
    const raw = (data as Uint8Array).slice();
    side.turn = side.turn.then(() => hear(channel, side, raw));
  };
}
