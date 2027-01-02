import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DirectChannel, PC_RTC_FACTORY } from '../../../core/direct/direct-channel';
import type { DirectOpenCause } from '../../../core/direct/direct-failure';
import { FilesChannel, FilesChannelClosed } from '../../../core/direct/files-channel';
import { sameBytes } from '../../../core/direct/files-frames';
import { PcChoice } from '../../../core/direct/pc-choice';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { UnsavedWork } from '../../../core/pwa/unsaved-work';
import { SessionState } from '../../../core/session/session-state';
import { PC_FILES_LIMITS, PcFiles, nameForPc, type PcFilesProgress } from './pc-files';
import { PcFilesApi } from './pc-files-api';
import { PcFilesDelivery, type Delivered, type SaveOptions } from './pc-files-deliver';
import { BLOCK, FakeFilesPc, patterned, phoneFile } from './pc-files-test-kit';

const PERSON = {
  id: 'person',
  email: 'person@example.com',
  displayName: 'person',
  role: 'guest' as const,
  permissions: ['module:pc', 'pc:files'],
};
const FAR = 'Para enviar arquivos, fique na mesma rede do PC. O texto funciona de qualquer lugar.';

function refusal(status: number, kind: string, extra: Record<string, unknown> = {}) {
  return new HttpErrorResponse({
    status,
    error: { type: `https://example.com/problems/${kind}`, status, ...extra },
  });
}

function setup(limits: Partial<{ receiveBytes: number; retryMs: readonly number[] }> = {}) {
  const pc = new FakeFilesPc();
  const session = signal<string | null>('control-1');
  const openFailure = signal<DirectOpenCause | null>(null);
  const direct = {
    pcSessionId: session.asReadonly(),
    pcOpenFailure: openFailure.asReadonly(),
    renewing: signal(false).asReadonly(),
    retryNow: vi.fn(),
  };
  const delivered: File[] = [];
  const delivery = {
    maxBytes: Number.POSITIVE_INFINITY,
    refusal: vi.fn<(name: string) => string | null>(() => null),
    deliver: vi.fn<(file: File, options?: SaveOptions) => Promise<Delivered>>(async (file) => {
      delivered.push(file);
      return 'kept';
    }),
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: PcFilesApi, useValue: pc.api },
      { provide: FilesChannel, useValue: pc.channel },
      { provide: DirectChannel, useValue: direct },
      { provide: PcFilesDelivery, useValue: delivery },
      { provide: PcAvailability, useValue: { inUse: () => 'pc-1' } },
      { provide: PC_RTC_FACTORY, useValue: () => undefined },
      {
        provide: PC_FILES_LIMITS,
        useValue: {
          receiveBytes: 5 * BLOCK,
          confirmCount: 20,
          confirmBytes: 500 * BLOCK,
          inboxItems: 10,
          retryMs: [0, 0],
          channelWaitMs: 60_000,
          ...limits,
        },
      },
    ],
  });
  TestBed.inject(SessionState).setUser(PERSON);
  const files = TestBed.inject(PcFiles);
  const seen: PcFilesProgress[] = [];
  const watch = () => {
    const now = files.progress();
    if (now && now !== seen.at(-1)) seen.push(now);
  };
  const ended = () =>
    vi.waitFor(() => {
      watch();
      expect(files.busy()).toBe(false);
    });
  return { pc, files, session, openFailure, direct, delivery, delivered, seen, ended };
}

describe('PcFiles', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    TestBed.inject(PcFiles).cancel();
    localStorage.clear();
  });

  it('asks for the session first, then for the transfer, and only then offers the channel', async () => {
    const { pc, files, ended } = setup();
    files.send([phoneFile('a.txt', patterned(10))]);
    await ended();
    expect(pc.calls).toEqual(['roots', 'put a.txt', 'open control-1']);
    expect(files.notice()).toBe('Enviado para Downloads > uniover.');
    expect(sameBytes(pc.folder.get('a.txt')!, patterned(10))).toBe(true);
  });

  it('sends one file at a time, in the order they were picked, over the same channel', async () => {
    const { pc, files, ended } = setup();
    files.send(['a', 'b'].map((name) => phoneFile(name, patterned(20))));
    expect(files.progress()).toMatchObject({ name: 'a', position: 1, total: 2 });
    files.send([phoneFile('c', patterned(30))]);
    expect(files.progress()).toMatchObject({ name: 'a', position: 1, total: 3 });
    await ended();
    expect(pc.calls).toEqual(['roots', 'put a', 'open control-1', 'put b', 'put c']);
    expect([...pc.folder.keys()]).toEqual(['a', 'b', 'c']);
  });

  it('sends to, and brings from, any folder, and says which one got the files', async () => {
    const { pc, files, delivered, ended } = setup();
    pc.roots = [
      { id: 'inbox', label: 'Arquivos recebidos' },
      { id: 'docs', label: 'Documentos' },
    ];
    const folder = { root: 'docs', path: ['Fotos'] };
    files.send([phoneFile('a', patterned(10))], folder);
    await ended();
    expect(pc.api.put.mock.calls[0][0].folder).toEqual(folder);
    expect(files.notice()).toBe('Enviado para Fotos.');
    expect(files.landed()).toEqual([folder]);
    files.send([phoneFile('b', patterned(10))], { root: 'docs', path: [] });
    await ended();
    expect(files.notice()).toBe('Enviado para Documentos.');

    pc.folder.set('c', patterned(20));
    pc.folder.set('d', patterned(30));
    const rows = ['c', 'd'].map((name) => ({ name, size: 20, onPc: true }));
    files.bringAll(rows, folder);
    await ended();
    expect(pc.calls.filter((call) => call.startsWith('get'))).toEqual(['get c 0', 'get d 0']);
    expect(pc.api.get.mock.calls.map(([request]) => request.folder)).toEqual([folder, folder]);
    expect(delivered.map(({ name }) => name)).toEqual(['c', 'd']);
  });

  it('of several files, the ones this phone cannot take are told and the others come', async () => {
    const { pc, files, delivered, ended } = setup();
    pc.folder.set('a', patterned(20));
    files.bringAll([
      { name: 'grande', size: 6 * BLOCK, onPc: true },
      { name: 'a', size: 20, onPc: true },
    ]);
    await ended();
    expect(delivered.map(({ name }) => name)).toEqual(['a']);
    expect(files.failures()).toEqual(['grande: Passa do limite de 5 MB.']);
  });

  it('learns the folders of the PC only after it answered something else', async () => {
    const { pc, files } = setup();
    expect(files.manages()).toBe(false);
    pc.failures.push(refusal(403, 'step-up-required', { action: 'devices.pc-files' }));
    await files.list();
    expect(pc.calls).toEqual(['list']);
    expect(files.manages()).toBe(false);

    pc.roots = [
      { id: 'inbox', label: 'Arquivos recebidos' },
      { id: 'docs', label: 'Documentos' },
    ];
    await files.list();
    await vi.waitFor(() => expect(files.manages()).toBe(true));
    expect(pc.calls).toEqual(['list', 'list', 'roots']);
    await files.list();
    expect(pc.calls.filter((call) => call === 'roots')).toHaveLength(1);
    TestBed.inject(PcChoice).choose({ id: 'pc-2', name: 'Outro' });
    expect(files.manages()).toBe(false);
  });

  it('a PC with only the received files offers nothing else', async () => {
    const { files, ended } = setup();
    files.send([phoneFile('a', patterned(10))]);
    await ended();
    expect(files.roots()).toHaveLength(1);
    expect(files.manages()).toBe(false);
  });

  it('an empty file needs no channel', async () => {
    const { pc, files, ended } = setup();
    files.send([phoneFile('vazio', patterned(0))]);
    await ended();
    expect(pc.calls).toEqual(['roots', 'put vazio']);
    expect(pc.folder.has('vazio')).toBe(true);
  });

  const SIZE = 3 * BLOCK + 9;
  it.each([BLOCK, 2 * BLOCK, 3 * BLOCK, SIZE])(
    'a cut while sending goes on from what the PC has: %i bytes',
    async (at) => {
      const { pc, files, ended } = setup();
      pc.cuts.push(at);
      files.send([phoneFile('a', patterned(SIZE))]);
      await ended();
      expect(pc.api.put.mock.calls[1][0].transferId).toBe(pc.api.put.mock.calls[0][0].transferId);
      // With the whole file there, the second beginning is all it takes.
      expect(pc.links).toHaveLength(at === SIZE ? 1 : 2);
      expect(sameBytes(pc.folder.get('a')!, patterned(SIZE))).toBe(true);
      expect(files.failures()).toEqual([]);
    },
  );

  it.each([BLOCK, 2 * BLOCK, 3 * BLOCK])(
    'a cut while bringing goes on from what is here: %i bytes',
    async (at) => {
      const { pc, files, delivered, ended } = setup();
      pc.folder.set('foto.jpg', patterned(SIZE));
      pc.cuts.push(at);
      files.bring({ name: 'foto.jpg', size: SIZE, onPc: true });
      await ended();
      expect(pc.calls).toContain(`get foto.jpg ${at}`);
      expect(delivered).toHaveLength(1);
      expect(delivered[0]).toMatchObject({ name: 'foto.jpg', type: 'image/jpeg', size: SIZE });
      const bytes = new Uint8Array(await delivered[0].arrayBuffer());
      expect(sameBytes(bytes, patterned(SIZE))).toBe(true);
    },
  );

  it('throws away what it had when the file changed on the PC', async () => {
    const { pc, files, delivered, ended } = setup();
    pc.folder.set('a', patterned(SIZE));
    pc.cuts.push(2 * BLOCK);
    const next = patterned(BLOCK + 1).reverse();
    const original = pc.api.get.getMockImplementation()!;
    pc.api.get.mockImplementationOnce(original);
    pc.api.get.mockImplementationOnce((request) => {
      pc.folder.set('a', next);
      return original({ ...request, offset: 0 });
    });
    files.bring({ name: 'a', size: SIZE, onPc: true });
    await ended();
    const bytes = new Uint8Array(await delivered[0].arrayBuffer());
    expect(bytes.length === next.length && sameBytes(bytes, next)).toBe(true);
  });

  it('tells the cut while it comes back, and keeps the percentage', async () => {
    const { pc, files } = setup({ retryMs: [60_000] });
    pc.cuts.push(BLOCK);
    files.send([phoneFile('a', patterned(4 * BLOCK))]);
    await vi.waitFor(() => expect(files.progress()?.cut).toBe(true));
    expect(files.door()).toBeNull();
    expect(files.progress()).toMatchObject({ name: 'a', percent: 0, position: 1, total: 1 });
    expect(TestBed.inject(UnsavedWork).reasons()).toContain('live');
  });

  it('cancel stops the file and the ones waiting, and the PC throws the part away', async () => {
    const { pc, files } = setup({ retryMs: [60_000] });
    pc.cuts.push(BLOCK);
    files.send(['a', 'b'].map((name) => phoneFile(name, patterned(2 * BLOCK))));
    await vi.waitFor(() => expect(files.progress()?.cut).toBe(true));
    files.cancel();
    expect(files.busy()).toBe(false);
    await vi.waitFor(() => expect(pc.calls.at(-1)).toBe('cancel a pc-1'));
    expect(pc.calls).not.toContain('put b');
    expect(files.notice()).toBeNull();
    expect(files.failures()).toEqual([]);
  });

  it('cancel in the middle of a block closes the channel, and the next file starts clean', async () => {
    const { pc, files, ended } = setup();
    let release: () => void = () => undefined;
    const slow = phoneFile('a', patterned(2 * BLOCK));
    vi.spyOn(slow, 'slice').mockImplementation(
      () =>
        ({
          arrayBuffer: () =>
            new Promise((resolve) => (release = () => resolve(new ArrayBuffer(BLOCK)))),
        }) as Blob,
    );
    files.send([slow]);
    await vi.waitFor(() => expect(slow.slice).toHaveBeenCalled());
    files.cancel();
    files.send([phoneFile('b', patterned(5))]);
    release();
    await ended();
    expect(pc.links[0].alive).toBe(false);
    expect([...pc.folder.keys()]).toEqual(['b']);
  });

  it('a file the PC refuses is told by name, and the next one goes', async () => {
    const { pc, files, ended } = setup();
    files.send(['a', 'b', 'c'].map((name) => phoneFile(name, patterned(5))));
    const put = pc.api.put.getMockImplementation()!;
    pc.api.put.mockImplementation((request) => {
      if (request.name === 'a') {
        throw refusal(409, 'pc-files-refused', { reason: 'no_space', missingBytes: 3 * 1024 ** 3 });
      }
      if (request.name === 'b') throw refusal(409, 'pc-files-refused', { reason: 'too_big' });
      return put(request);
    });
    await ended();
    expect(files.failures()).toEqual([
      'a: faltam 3 GB livres no PC.',
      'b: é grande demais para o PC.',
    ]);
    expect(files.notice()).toBe('Enviado para Downloads > uniover.');
    expect([...pc.folder.keys()]).toEqual(['c']);
  });

  it('a file the phone can no longer read frees the place in the PC for the next one', async () => {
    const { pc, files, ended } = setup();
    const lost = phoneFile('a', patterned(2 * BLOCK));
    vi.spyOn(lost, 'slice').mockImplementation(() => {
      throw new DOMException('', 'NotReadableError');
    });
    files.send([lost, phoneFile('b', patterned(5))]);
    await ended();
    expect(files.failures()).toEqual(['a: o celular não conseguiu ler o arquivo.']);
    expect(pc.calls).toContain('cancel a pc-1');
    expect([...pc.folder.keys()]).toEqual(['b']);
  });

  describe('closed doors', () => {
    it('the account without the permission, whatever else is open', () => {
      const { files } = setup();
      TestBed.inject(SessionState).setUser({ ...PERSON, permissions: ['module:pc'] });
      expect(files.door()).toEqual({
        kind: 'closed',
        text: 'Sua conta não tem permissão para arquivos.',
      });
    });

    it.each<[DirectOpenCause, string]>([
      ['open-timeout', FAR],
      ['connection-failed', FAR],
      ['device-pending', 'Aceite no PC para continuar.'],
      ['offer-network', 'Sem conexão com o servidor.'],
    ])('the control channel that did not open says why: %s', (cause, text) => {
      const { files, session, openFailure } = setup();
      session.set(null);
      expect(files.door()).toBeNull();
      openFailure.set(cause);
      expect(files.door()?.text).toBe(text);
      session.set('control-2');
      expect(files.door()).toBeNull();
    });

    it.each<[string, HttpErrorResponse, string]>([
      [
        'off on the PC',
        refusal(409, 'pc-files-refused', { reason: 'unsupported' }),
        'Ligue os arquivos no programa do PC para usar.',
      ],
      ['not accepted yet', refusal(403, 'pc-device-pending'), 'Aceite no PC para continuar.'],
      [
        'no passkey',
        refusal(403, 'step-up-required', { action: 'devices.pc-files' }),
        'Confirme com a passkey para usar os arquivos.',
      ],
    ])('waits for the person, and goes on when they ask again: %s', async (_, error, text) => {
      const { pc, files, ended } = setup();
      pc.failures.push(error);
      files.send([phoneFile('a', patterned(5))]);
      await vi.waitFor(() => expect(files.door()).toEqual({ kind: 'person', text }));
      expect(files.busy()).toBe(true);
      expect(pc.calls).toEqual(['roots']);
      files.retry();
      await ended();
      expect(files.door()).toBeNull();
      expect(pc.folder.has('a')).toBe(true);
    });

    it.each<[string, HttpErrorResponse, string]>([
      ['no permission', refusal(403, 'forbidden'), 'Sua conta não tem permissão para arquivos.'],
      [
        'denied on the PC',
        refusal(403, 'pc-device-denied'),
        'Alguém respondeu Não no PC. Tente de novo daqui a uma hora.',
      ],
      [
        'off on the server',
        refusal(403, 'pc-files-disabled'),
        'A troca de arquivos com o PC está desativada.',
      ],
    ])('stops everything when asking again changes nothing: %s', async (_, error, text) => {
      const { pc, files, ended } = setup();
      pc.failures.push(error);
      files.send(['a', 'b'].map((name) => phoneFile(name, patterned(5))));
      await ended();
      expect(files.door()).toEqual({ kind: 'closed', text });
      expect(files.failures()).toEqual([]);
      expect(pc.calls).toEqual(['roots']);
    });

    it('a channel of the files that never opens is told after the tries', async () => {
      const { pc, files, ended } = setup();
      const closed = () => new FilesChannelClosed('open-timeout', new Error());
      pc.closedDoors.push(closed(), closed(), closed());
      files.send([phoneFile('a', patterned(5))]);
      await vi.waitFor(() => expect(files.door()?.text).toBe(FAR));
      expect(pc.api.put).toHaveBeenCalledTimes(3);
      files.retry();
      await ended();
      expect(pc.folder.has('a')).toBe(true);
    });

    it('goes on by itself when the control channel comes back', async () => {
      const { pc, files, session, openFailure, ended } = setup();
      session.set(null);
      openFailure.set('connection-failed');
      files.send([phoneFile('a', patterned(5))]);
      await vi.waitFor(() => expect(files.door()?.text).toBe(FAR));
      expect(pc.calls).toEqual([]);
      session.set('control-2');
      openFailure.set(null);
      await ended();
      expect(pc.calls).toContain('open control-2');
    });
  });

  it('a session that ended is opened again by the next control call, with the same transfer', async () => {
    const { pc, files, ended } = setup();
    pc.cuts.push(BLOCK);
    const put = pc.api.put.getMockImplementation()!;
    pc.api.put.mockImplementationOnce(put).mockImplementationOnce(() => {
      throw refusal(403, 'step-up-required', { action: 'devices.pc-files' });
    });
    files.send([phoneFile('a', patterned(2 * BLOCK))]);
    await vi.waitFor(() => expect(files.door()?.kind).toBe('person'));
    files.retry();
    await ended();
    expect(new Set(pc.api.put.mock.calls.map(([request]) => request.transferId)).size).toBe(1);
    expect(sameBytes(pc.folder.get('a')!, patterned(2 * BLOCK))).toBe(true);
  });

  it('tells the limit before anything is asked of the PC', () => {
    const { pc, files } = setup();
    files.bring({ name: 'video.mp4', size: 5 * BLOCK + 1, onPc: true });
    expect(files.failures()).toEqual(['video.mp4: Passa do limite de 5 MB.']);
    expect(files.busy()).toBe(false);
    expect(pc.calls).toEqual([]);
  });

  it('keeps the file that the system only takes from a tap, until the tap', async () => {
    const { pc, files, delivery, ended } = setup();
    pc.folder.set('a', patterned(5));
    delivery.deliver.mockResolvedValueOnce('tap');
    files.bring({ name: 'a', size: 5, onPc: true });
    await ended();
    expect(files.ready().map((file) => file.name)).toEqual(['a']);
    await files.save(files.ready()[0]);
    expect(files.ready()).toEqual([]);
  });

  describe('the phone does not save', () => {
    it('tells it, keeps the bytes, and trying again does not ask the PC', async () => {
      const { pc, files, delivery, delivered, ended } = setup();
      pc.folder.set('a.pdf', patterned(BLOCK + 5));
      delivery.deliver.mockRejectedValueOnce({ code: 'full' }).mockRejectedValueOnce(new Error());
      files.bring({ name: 'a.pdf', size: BLOCK + 5, onPc: true });
      await vi.waitFor(() => expect(files.door()?.text).toContain('Falta espaço no celular.'));
      expect(files.door()?.kind).toBe('person');
      expect(files.busy()).toBe(true);
      const asked = [...pc.calls];

      files.retry();
      await vi.waitFor(() => expect(files.door()?.text).toBe('O celular não salvou o arquivo.'));
      files.retry();
      await ended();
      expect(files.door()).toBeNull();
      expect(files.failures()).toEqual([]);
      expect(delivery.deliver).toHaveBeenCalledTimes(3);
      const bytes = new Uint8Array(await delivered[0].arrayBuffer());
      expect(sameBytes(bytes, patterned(BLOCK + 5))).toBe(true);
      expect(pc.calls).toEqual(asked);
    });

    it('stays told when the channel comes back: only the person can solve it', async () => {
      const { pc, files, session, delivery } = setup();
      pc.folder.set('a.pdf', patterned(5));
      delivery.deliver.mockImplementationOnce(async () => {
        session.set(null);
        throw new Error();
      });
      files.bring({ name: 'a.pdf', size: 5, onPc: true });
      await vi.waitFor(() => expect(files.door()?.kind).toBe('person'));
      session.set('control-2');
      TestBed.tick();
      await new Promise((resolve) => setTimeout(resolve));
      expect(files.door()?.kind).toBe('person');
      expect(delivery.deliver).toHaveBeenCalledOnce();
    });

    it('cancel gives the file up, and the PC has nothing to throw away', async () => {
      const { pc, files, delivery } = setup();
      pc.folder.set('a.pdf', patterned(5));
      delivery.deliver.mockRejectedValueOnce(new Error());
      files.bring({ name: 'a.pdf', size: 5, onPc: true });
      await vi.waitFor(() => expect(files.door()).not.toBeNull());
      files.cancel();
      await new Promise((resolve) => setTimeout(resolve));
      expect(files.busy()).toBe(false);
      expect(files.door()).toBeNull();
      expect(files.failures()).toEqual([]);
      expect(pc.api.cancel).not.toHaveBeenCalled();
    });

    it('cancel in the middle of the save reaches the app', async () => {
      const { pc, files, delivery } = setup();
      pc.folder.set('a.pdf', patterned(5));
      delivery.deliver.mockImplementationOnce(
        (_file, options) =>
          new Promise((_resolve, reject) =>
            options!.signal!.addEventListener('abort', () => reject(new Error())),
          ),
      );
      files.bring({ name: 'a.pdf', size: 5, onPc: true });
      await vi.waitFor(() => expect(delivery.deliver).toHaveBeenCalled());
      files.cancel();
      await new Promise((resolve) => setTimeout(resolve));
      expect(files.door()).toBeNull();
      expect(files.failures()).toEqual([]);
    });

    it('a file saved from a tap stays to be tapped again, and one tap saves it once', async () => {
      const { files, delivery } = setup();
      const file = phoneFile('a.csv', patterned(5));
      files.ready.set([file]);
      delivery.deliver.mockRejectedValueOnce(new Error());
      await files.save(file);
      expect(files.ready()).toEqual([file]);
      expect(files.failures()).toEqual(['a.csv: O celular não salvou o arquivo.']);
      await Promise.all([files.save(file), files.save(file)]);
      expect(files.ready()).toEqual([]);
      expect(files.failures()).toEqual([]);
      expect(delivery.deliver).toHaveBeenCalledTimes(2);
    });

    it('says before the transfer that this phone cannot receive the file', () => {
      const { pc, files, delivery } = setup();
      delivery.refusal.mockReturnValue('Atualize o app para trazer arquivos.');
      files.bring({ name: 'a.pdf', size: 5, onPc: true });
      expect(files.failures()).toEqual(['a.pdf: Atualize o app para trazer arquivos.']);
      expect(files.busy()).toBe(false);
      expect(pc.calls).toEqual([]);
    });
  });

  it('the progress goes on while the phone writes', async () => {
    const { pc, files, delivery, ended } = setup();
    pc.folder.set('a.pdf', patterned(10));
    const told: unknown[] = [];
    delivery.deliver.mockImplementationOnce(async (_file, options) => {
      for (const bytes of [0, 4, 10]) {
        options!.progress!(bytes);
        const { name, percent } = files.progress()!;
        told.push([name, percent]);
      }
      return 'kept';
    });
    files.bring({ name: 'a.pdf', size: 10, onPc: true });
    await ended();
    expect(told).toEqual([
      ['Salvando a.pdf', 0],
      ['Salvando a.pdf', 40],
      ['Salvando a.pdf', 100],
    ]);
  });

  it('asks before more than 20 files or 500 MB', () => {
    const { files } = setup();
    const many = (count: number) =>
      Array.from({ length: count }, () => phoneFile('a', patterned(1)));
    expect(files.needsConfirmation(many(20))).toBe(false);
    expect(files.needsConfirmation(many(21))).toBe(true);
    const big = { size: 500 * BLOCK } as File;
    expect(files.needsConfirmation([big])).toBe(false);
    expect(files.needsConfirmation([big, { size: 1 } as File])).toBe(true);
  });

  it('lists the last 10 files, and the list that was refused is read when asked again', async () => {
    const { pc, files } = setup();
    for (let index = 0; index < 12; index++) pc.folder.set(`${index}`, patterned(index));
    pc.failures.push(refusal(403, 'pc-device-pending'));
    await files.list();
    expect(files.inbox()).toBeNull();
    expect(files.door()?.text).toBe('Aceite no PC para continuar.');
    files.retry();
    await vi.waitFor(() => expect(files.inbox()).toHaveLength(10));
    expect(files.door()).toBeNull();
  });

  it('another PC gets nothing of the previous one: the transfer is cancelled where it was', async () => {
    const { pc, files } = setup({ retryMs: [60_000] });
    pc.cuts.push(BLOCK);
    files.send([phoneFile('a', patterned(2 * BLOCK))]);
    await vi.waitFor(() => expect(files.progress()?.cut).toBe(true));
    TestBed.inject(PcChoice).choose({ id: 'pc-2', name: 'PC 2' });
    expect(files.busy()).toBe(false);
    await vi.waitFor(() => expect(pc.calls.at(-1)).toBe('cancel a pc-1'));
  });

  it('another account ends it with no request in its name, and finds nothing here', async () => {
    const { pc, files } = setup({ retryMs: [60_000] });
    files.ready.set([phoneFile('de antes', patterned(1))]);
    pc.cuts.push(BLOCK);
    files.send([phoneFile('a', patterned(2 * BLOCK))]);
    await vi.waitFor(() => expect(files.progress()?.cut).toBe(true));
    TestBed.inject(SessionState).setUser({ ...PERSON, id: 'other' });
    await vi.waitFor(() => expect(files.busy()).toBe(false));
    expect(files.ready()).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve));
    expect(pc.api.cancel).not.toHaveBeenCalled();
  });

  it('leaves no name in the storage of the phone', async () => {
    const { files, ended } = setup();
    files.send([phoneFile('segredo.txt', patterned(5))]);
    await ended();
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain('segredo');
  });
});

describe('nameForPc', () => {
  it.each([
    ['foto.jpg', 'foto.jpg'],
    ['12:30?.png', '12_30_.png'],
    ['fim. . ', 'fim'],
    ['...', '_'],
    ['con.txt', '_con.txt'],
    ['Cafe\u0301.txt', 'Café.txt'],
    [`${'a'.repeat(300)}.pdf`, `${'a'.repeat(251)}.pdf`],
  ])('%s goes as %s', (name, expected) => {
    expect(nameForPc(name)).toBe(expected);
  });
});
