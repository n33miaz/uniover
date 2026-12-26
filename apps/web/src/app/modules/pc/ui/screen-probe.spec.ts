import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import {
  DirectChannel,
  DirectSignaling,
  PC_RTC_FACTORY,
} from '../../../core/direct/direct-channel';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { LiveScreenWork } from '../../../core/pwa/live-screen-work';
import { UnsavedWork } from '../../../core/pwa/unsaved-work';
import { SessionState } from '../../../core/session/session-state';
import { PcSharing } from '../data/pc-sharing';
import { PcScreenProbeLease } from '../data/screen-probe-lease';
import { PcScreenProbe } from './screen-probe';

class FakeScreenChannel extends EventTarget {
  readonly send = vi.fn<(message: string) => void>();
  readonly close = vi.fn();
  binaryType = '';

  receive(data: string | ArrayBuffer): void {
    this.dispatchEvent(new MessageEvent('message', { data }));
  }
}

class FakeScreenConnection extends EventTarget {
  readonly iceGatheringState = 'complete';
  readonly close = vi.fn();
  readonly channel = new FakeScreenChannel();
  readonly createDataChannel = vi.fn(() => this.channel);
  localDescription: RTCSessionDescriptionInit | null = null;

  async createOffer(): Promise<RTCSessionDescriptionInit> {
    return { type: 'offer', sdp: 'OFERTA' };
  }

  async setLocalDescription(description: RTCSessionDescriptionInit): Promise<void> {
    this.localDescription = description;
  }

  async setRemoteDescription(): Promise<void> {
    this.channel.dispatchEvent(new Event('open'));
  }
}

const MONITORS = JSON.stringify({
  k: 's.mon',
  monitors: [{ id: 0, width: 1920, height: 1080, primary: true, x: 0, y: 0 }],
  layout: 123,
});
const CHUNK_BYTES = 16 * 1024;

function framePacket(sequence: number, jpegWidth = 1280): ArrayBuffer {
  const packet = new Uint8Array(CHUNK_BYTES + 32);
  const view = new DataView(packet.buffer);
  view.setUint32(0, 0x554f5346);
  view.setUint8(4, 1);
  view.setUint16(6, 1280);
  view.setUint16(8, 720);
  view.setUint16(10, sequence);
  view.setUint32(12, packet.length - 16);
  // SOI e APP0 levam o SOF a cruzar o limite de um fragmento.
  packet.set([0xff, 0xd8, 0xff, 0xe0], 16);
  view.setUint16(20, CHUNK_BYTES - 26);
  packet.set(
    [0xff, 0xc0, 0, 11, 8, 2, 208, jpegWidth >> 8, jpegWidth & 0xff, 1, 1, 0x11, 0],
    CHUNK_BYTES - 6,
  );
  return packet.buffer;
}

function setup(role = signal<'owner' | 'guest'>('owner'), shared = signal(true)) {
  const session = signal<string | null>('sessao-ponteiro');
  const pongs = new Subject<{ sessionId: string; milliseconds: number }>();
  const peer = new FakeScreenConnection();
  const factory = vi.fn(() => peer);
  const signaling = {
    offer: vi.fn(async () => ({
      sessionId: 'sessao-tela',
      sdp: 'RESPOSTA',
      token: 'autorizacao-tela',
      scopes: ['screen'],
    })),
    close: vi.fn(async () => undefined),
  };
  TestBed.configureTestingModule({
    providers: [
      {
        provide: DirectChannel,
        useValue: { pcSessionId: session, pointerRtt: pongs.asObservable() },
      },
      { provide: DirectSignaling, useValue: signaling },
      { provide: PC_RTC_FACTORY, useValue: factory },
      { provide: PcAvailability, useValue: { capabilities: () => ['pc.screen.v1'] } },
      { provide: SessionState, useValue: { isAuthenticated: () => true, role } },
      { provide: PcSharing, useValue: { can: (scope: string) => scope !== 'screen' || shared() } },
    ],
  });

  const fixture = TestBed.createComponent(PcScreenProbe);
  fixture.detectChanges();
  const root: HTMLElement = fixture.nativeElement;
  const measure = () => root.querySelector<HTMLButtonElement>('button')!;
  async function open() {
    measure().click();
    for (let microtask = 0; microtask < 8; microtask++) await Promise.resolve();
  }
  return { fixture, root, peer, factory, signaling, session, pongs, measure, open };
}

describe('Medição da tela do PC', () => {
  it('is not offered on a shared PC without the screen, and stops when the screen is taken back', async () => {
    const shared = signal(true);
    const { root, fixture, open, peer } = setup(undefined, shared);
    await open();
    expect(peer.close).not.toHaveBeenCalled();
    shared.set(false);
    fixture.detectChanges();
    expect(peer.close).toHaveBeenCalled();
    expect(root.querySelector('.controls')).toBeNull();
    expect(root.textContent).toContain('A medição de tela não está disponível neste PC.');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('does not count picking a width or frame rate as live work, so a new version is not held by them', () => {
    const { fixture, root } = setup();
    TestBed.inject(LiveScreenWork).start();
    const unsaved = TestBed.inject(UnsavedWork);
    for (const [index, value] of [
      [0, '1920'],
      [1, '3'],
    ] as const) {
      const select = root.querySelectorAll('select')[index];
      select.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    fixture.detectChanges();
    expect(unsaved.hasUnsaved()).toBe(false);
  });

  it('holds automatic reloads while a measurement runs, and lets go once it stops', async () => {
    const { fixture, root, open } = setup();
    const unsaved = TestBed.inject(UnsavedWork);
    await open();
    fixture.detectChanges();
    expect(unsaved.reasons()).toContain('live');
    root.querySelector<HTMLButtonElement>('button')!.click();
    fixture.detectChanges();
    expect(unsaved.hasUnsaved()).toBe(false);
  });

  it('abre outro par via sinalização existente só com ação do dono', async () => {
    const role = signal<'owner' | 'guest'>('guest');
    const { fixture, factory, signaling, peer, measure, open } = setup(role);

    expect(measure().disabled).toBe(true);
    await open();
    expect(factory).not.toHaveBeenCalled();
    role.set('owner');
    fixture.detectChanges();
    expect(measure().disabled).toBe(false);
    await open();

    expect(peer.createDataChannel).toHaveBeenCalledWith('screen', { ordered: true });
    expect(signaling.offer).toHaveBeenCalledWith('OFERTA', {
      scopes: ['screen'],
      tvId: null,
      parentSessionId: 'sessao-ponteiro',
    });
    expect(peer.channel.send).toHaveBeenCalledWith(
      JSON.stringify({ k: 'auth', token: 'autorizacao-tela' }),
    );

    document.defaultView?.dispatchEvent(new Event('pagehide'));
    expect(peer.close).toHaveBeenCalledOnce();
    expect(signaling.close).toHaveBeenCalledExactlyOnceWith('sessao-tela', true);
  });

  it('holds the screen lease while it measures, so the warm screen steps aside before the offer', async () => {
    const { signaling, open } = setup();
    const lease = TestBed.inject(PcScreenProbeLease);
    signaling.offer.mockImplementationOnce(async () => {
      expect(lease.probing()).toBe(true);
      return {
        sessionId: 'sessao-tela',
        sdp: 'RESPOSTA',
        token: 'autorizacao-tela',
        scopes: ['screen'],
      };
    });
    expect(lease.probing()).toBe(false);
    await open();
    expect(signaling.offer).toHaveBeenCalledOnce();
    expect(lease.probing()).toBe(true);

    document.defaultView?.dispatchEvent(new Event('pagehide'));
    expect(lease.probing()).toBe(false);
  });

  it('shows waiting for direct channel when authenticated but no direct session yet', () => {
    const { fixture, root, session } = setup();
    session.set(null);
    fixture.detectChanges();
    expect(root.textContent).toContain('Aguardando o canal direto do PC na rede local.');
  });

  it.each([
    ['monitor atual', MONITORS, false],
    ['monitor único', '{"k":"s.mon","width":1920,"height":1080}', false],
    ['JPEG sem cabeçalho binário', '{"k":"ready"}', true],
  ] as const)('mede toque e pongs por 60 s com %s', async (_name, greeting, rawJpeg) => {
    const { fixture, root, peer, signaling, pongs, open } = setup();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const decode = vi.fn(async (blob: Blob) => {
      expect(blob.size).toBe(CHUNK_BYTES + 16);
      return { width: 1280, height: 720, close: vi.fn() };
    });
    vi.stubGlobal('createImageBitmap', decode);
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
      setTimeout(() => callback(performance.now()), 1),
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
      getImageData: () => {
        const { marker } = JSON.parse(peer.channel.send.mock.lastCall![0]) as { marker: number };
        const data = new Uint8ClampedArray(128 * 4);
        for (let bit = 0; bit < 16; bit++) {
          if (marker & (1 << bit)) data[(4 + 8 * bit) * 4] = 255;
        }
        return { data };
      },
    } as unknown as CanvasRenderingContext2D);
    const copy = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText: copy } });

    await open();
    expect(peer.channel.send).toHaveBeenLastCalledWith(
      JSON.stringify({ k: 'auth', token: 'autorizacao-tela' }),
    );
    peer.channel.receive(greeting);
    expect(peer.channel.binaryType).toBe('arraybuffer');
    expect(peer.channel.send).toHaveBeenLastCalledWith(
      JSON.stringify({ k: 's.get', width: 1280, fps: 8, marker: 1, reset: true }),
    );
    for (let elapsed = 0; elapsed < 60_000; elapsed += 5_000) {
      const frame = framePacket(elapsed / 5_000 + 1);
      const packet = rawJpeg ? frame.slice(16) : frame;
      const stats = { bytes: packet.byteLength, cpu: rawJpeg ? 19 : null, privateMB: 63 };
      peer.channel.receive(JSON.stringify(rawJpeg ? stats : { k: 's.stat', ...stats }));
      peer.channel.receive(packet.slice(0, CHUNK_BYTES));
      if (!rawJpeg) peer.channel.receive('{"k":"s.cur","x":10,"y":20}');
      peer.channel.receive(packet.slice(CHUNK_BYTES));
      if (elapsed === 0) fixture.componentInstance.markTouch(performance.now());
      await vi.advanceTimersByTimeAsync(5);
      pongs.next({ sessionId: 'outro-ponteiro', milliseconds: 80 });
      pongs.next({ sessionId: 'sessao-ponteiro', milliseconds: 10 });
      await vi.advanceTimersByTimeAsync(995);
      for (let second = 1; second < 5; second++) {
        pongs.next({ sessionId: 'sessao-ponteiro', milliseconds: 10 });
        await vi.advanceTimersByTimeAsync(1_000);
      }
    }

    expect(decode).toHaveBeenCalledTimes(12);
    expect(peer.close).toHaveBeenCalledOnce();
    expect(signaling.close).toHaveBeenCalledExactlyOnceWith('sessao-tela', true);
    fixture.detectChanges();
    const copyButton = Array.from(root.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Copiar resultados',
    );
    expect(root.textContent).toContain('O marcador identifica o quadro pedido pelo toque.');
    expect(copyButton).toBeDefined();
    copyButton?.click();
    expect(copy).toHaveBeenCalledWith(expect.stringContaining('| Duração | 60 s | 60 s |'));
    expect(copy).toHaveBeenCalledWith(
      expect.stringMatching(/\| Toque até o quadro marcado, p50 \| [\d,.]+ ms \(n=1\) \|/),
    );
    expect(copy).toHaveBeenCalledWith(
      expect.stringContaining('| Toque até o quadro marcado, p95 |'),
    );
    expect(copy).toHaveBeenCalledWith(
      expect.stringContaining('| RTT do ponteiro, p95 | 10 ms (n=60) |'),
    );
    expect(copy).toHaveBeenCalledWith(
      expect.stringContaining('| JPEG binário e ponteiro ativos por 60 s | Sim | Sim |'),
    );
    expect(copy).toHaveBeenCalledWith(
      expect.stringContaining(`| CPU média do processo de tela | ${rawJpeg ? '19' : '—'}%`),
    );
    expect(copy).toHaveBeenCalledWith(
      expect.stringContaining('| Pico de memória privada do processo de tela | 63 MB'),
    );
  });

  it.each([
    ['{"k":"ready"}', 1281, false],
    [MONITORS, 1280, false],
    ['{"k":"ready"}', 1280, true],
  ] as const)(
    'recusa JPEG fora dos limites ou formato trocado (%s, %i, %s)',
    async (greeting, width, taggedStats) => {
      const { fixture, root, peer, open } = setup();
      const decode = vi.fn();
      vi.stubGlobal('createImageBitmap', decode);
      await open();
      peer.channel.receive(greeting);
      const jpeg = framePacket(1, width).slice(16);
      peer.channel.receive(
        JSON.stringify({
          ...(taggedStats ? { k: 's.stat' } : {}),
          bytes: jpeg.byteLength,
          cpu: 19,
          privateMB: 63,
        }),
      );
      peer.channel.receive(jpeg);
      fixture.detectChanges();
      expect(decode).not.toHaveBeenCalled();
      expect(root.textContent).toContain('Não foi possível medir a tela.');
    },
  );

  it.each([
    { jpegWidth: 1281, omitHeader: false },
    { jpegWidth: 1280, omitHeader: true },
  ])(
    'recusa quadro antes de decodificar se o SOF ou a contagem de bytes divergir (%j)',
    async ({ jpegWidth, omitHeader }) => {
      const { fixture, root, peer, open } = setup();
      const decode = vi.fn();
      vi.stubGlobal('createImageBitmap', decode);
      await open();
      peer.channel.receive(MONITORS);
      const packet = framePacket(1, jpegWidth);
      const bytes = packet.byteLength - (omitHeader ? 16 : 0);
      peer.channel.receive(JSON.stringify({ k: 's.stat', bytes, cpu: 19, privateMB: 63 }));
      peer.channel.receive(packet.slice(0, CHUNK_BYTES));
      peer.channel.receive(packet.slice(CHUNK_BYTES));
      fixture.detectChanges();
      expect(decode).not.toHaveBeenCalled();
      expect(root.textContent).toContain('Não foi possível medir a tela.');
    },
  );
});
