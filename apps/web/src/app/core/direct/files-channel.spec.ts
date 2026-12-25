import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { DEVICE_KEYS } from '../auth/device-keys';
import { OPEN_TIMEOUT_MS } from './direct-link';
import { PC_RTC_FACTORY } from './direct-signaling';
import { FILES_MAX_BUFFERED, FilesChannel } from './files-channel';
import { FilesCut } from './files-transfer';
import { PcHttp } from './pc-http';

class FakeChannel extends EventTarget {
  readyState = 'connecting';
  bufferedAmount = 0;
  binaryType = 'blob';
  bufferedAmountLowThreshold = 0;
  readonly sent: unknown[] = [];
  constructor(
    readonly label: string,
    readonly options: RTCDataChannelInit,
  ) {
    super();
  }
  send(data: unknown): void {
    this.sent.push(data);
  }
  open(): void {
    this.readyState = 'open';
    this.dispatchEvent(new Event('open'));
  }
  close(): void {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.dispatchEvent(new Event('close'));
  }
}

class FakeConnection extends EventTarget {
  iceGatheringState = 'complete';
  connectionState = 'new';
  localDescription: { sdp: string } | null = null;
  answered = false;
  closed = false;
  channel!: FakeChannel;
  createDataChannel(label: string, options: RTCDataChannelInit) {
    return (this.channel = new FakeChannel(label, options));
  }
  createOffer() {
    return Promise.resolve({
      type: 'offer',
      sdp: 'v=0\r\nm=application\r\na=fingerprint:sha-256 AA',
    });
  }
  setLocalDescription(description: { sdp: string }) {
    this.localDescription = description;
    return Promise.resolve();
  }
  setRemoteDescription() {
    this.answered = true;
    return Promise.resolve();
  }
  close(): void {
    this.closed = true;
  }
}

function setup(answer: object = { sessionId: 'f1', sdp: 'ANSWER', token: 'T', scopes: ['files'] }) {
  const connection = new FakeConnection();
  const http = {
    offer: vi.fn<(payload: Record<string, unknown>, namesPc: boolean) => unknown>(() => of(answer)),
    session: vi.fn(() => of(null)),
  };
  const prove = vi.fn(() => Promise.resolve({ publicKey: 'KEY', signature: 'SIGN' }));
  TestBed.configureTestingModule({
    providers: [
      { provide: PcHttp, useValue: http },
      { provide: DEVICE_KEYS, useValue: { prove } },
      { provide: PC_RTC_FACTORY, useValue: () => connection },
    ],
  });
  const channel = TestBed.inject(FilesChannel);
  const person = new AbortController();
  const open = () => channel.open('control-1', person.signal);
  return { connection, http, open, person };
}

async function opened() {
  const all = setup();
  const opening = all.open();
  await vi.waitFor(() => expect(all.connection.answered).toBe(true));
  all.connection.channel.open();
  return { ...all, link: await opening };
}

describe('FilesChannel', () => {
  afterEach(() => vi.useRealTimers());

  it('offers only the files, under the control channel, signed by this device and to the chosen PC', async () => {
    const { connection, http, link } = await opened();
    expect(connection.channel.label).toBe('files');
    // Ordered and reliable: the PC closes any other.
    expect(connection.channel.options).toEqual({ ordered: true });
    const [payload, namesPc] = http.offer.mock.calls[0];
    expect(payload).toEqual({
      sdp: expect.stringContaining('a=x-uniover-peer:KEY.SIGN'),
      scopes: ['files'],
      parentSessionId: 'control-1',
    });
    expect(namesPc).toBe(true);
    expect(connection.channel.sent).toEqual([JSON.stringify({ k: 'auth', token: 'T' })]);
    expect(link.alive).toBe(true);
  });

  it('keeps what arrives before anyone listens, in order', async () => {
    const { connection, link } = await opened();
    for (const data of [1, 2]) {
      connection.channel.dispatchEvent(new MessageEvent('message', { data }));
    }
    const heard: unknown[] = [];
    link.listen((data) => heard.push(data));
    connection.channel.dispatchEvent(new MessageEvent('message', { data: 3 }));
    expect(heard).toEqual([1, 2, 3]);
  });

  it('waits for room when the channel is full', async () => {
    const { connection, link } = await opened();
    connection.channel.bufferedAmount = FILES_MAX_BUFFERED;
    const sending = link.send(new Uint8Array(1));
    await Promise.resolve();
    expect(connection.channel.sent).toHaveLength(1);
    connection.channel.bufferedAmount = 0;
    connection.channel.dispatchEvent(new Event('bufferedamountlow'));
    await sending;
    expect(connection.channel.sent).toHaveLength(2);
  });

  it('a drop ends the link, whoever waits for room, and the session in the API', async () => {
    const { connection, http, link } = await opened();
    connection.channel.bufferedAmount = FILES_MAX_BUFFERED;
    const sending = link.send(new Uint8Array(1));
    connection.connectionState = 'failed';
    connection.dispatchEvent(new Event('connectionstatechange'));
    await expect(sending).rejects.toBeInstanceOf(FilesCut);
    await link.closed;
    expect(link.alive).toBe(false);
    expect(http.session).toHaveBeenCalledWith('f1', 'close', null, false);
  });

  it('gives up a channel that never opens, with the same cause as the control channel', async () => {
    vi.useFakeTimers();
    const { connection, open } = setup();
    const opening = open();
    const failed = expect(opening).rejects.toMatchObject({ reason: 'open-timeout' });
    await vi.advanceTimersByTimeAsync(OPEN_TIMEOUT_MS + 1_000);
    await failed;
    expect(connection.closed).toBe(true);
  });

  it('keeps what the API answered to a refused offer', async () => {
    const { http, open } = setup();
    const error = new HttpErrorResponse({ status: 403, error: { type: '/pc-device-pending' } });
    http.offer.mockReturnValue(throwError(() => error));
    await expect(open()).rejects.toMatchObject({ reason: 'device-pending', error });
  });

  it('an offer the API did not grant for files opens nothing', async () => {
    const { connection, open } = setup({ sessionId: 'f1', sdp: 'A', token: 'T', scopes: ['pc'] });
    await expect(open()).rejects.toMatchObject({ reason: 'offer-failed' });
    expect(connection.answered).toBe(false);
  });

  it('closes with the person, also while it opens', async () => {
    const { connection, open, person } = setup();
    const opening = open();
    await vi.waitFor(() => expect(connection.answered).toBe(true));
    person.abort();
    await expect(opening).rejects.toMatchObject({ error: expect.any(FilesCut) });
    expect(connection.channel.sent).toEqual([]);
  });
});
