import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DirectChannel, PC_RTC_FACTORY } from '../../../core/direct/direct-channel';
import { FilesChannel } from '../../../core/direct/files-channel';
import { parseFilesFrame } from '../../../core/direct/files-frames';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { SessionState } from '../../../core/session/session-state';
import { PC_FILES_LIMITS, PC_FILES_SESSION_MS, PcFiles } from './pc-files';
import { PC_INBOX, PcFilesApi, type PcFilesFolder } from './pc-files-api';
import { PcFilesDelivery, type Delivered } from './pc-files-deliver';
import { BLOCK, FakeFilesPc, patterned } from './pc-files-test-kit';

const SIZE = BLOCK + 5;
const PERSON = {
  id: 'person',
  email: 'person@example.com',
  displayName: 'person',
  role: 'guest' as const,
  permissions: ['module:pc', 'pc:files'],
};

function setup() {
  const pc = new FakeFilesPc();
  pc.folder.set('a.pdf', patterned(SIZE));
  const direct = {
    pcSessionId: signal<string | null>('control-1').asReadonly(),
    pcOpenFailure: signal(null).asReadonly(),
    renewing: signal(false).asReadonly(),
    retryNow: vi.fn(),
  };
  const deliver = vi.fn<(file: File) => Promise<Delivered>>(async () => 'kept');
  const delivery = { maxBytes: Number.POSITIVE_INFINITY, refusal: () => null, deliver };
  const limits = {
    receiveBytes: 5 * BLOCK,
    confirmCount: 20,
    confirmBytes: 500 * BLOCK,
    inboxItems: 10,
    retryMs: [0, 0],
    channelWaitMs: 60_000,
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: PcFilesApi, useValue: pc.api },
      { provide: FilesChannel, useValue: pc.channel },
      { provide: DirectChannel, useValue: direct },
      { provide: PcFilesDelivery, useValue: delivery },
      { provide: PcAvailability, useValue: { inUse: () => 'pc-1' } },
      { provide: PC_RTC_FACTORY, useValue: () => undefined },
      { provide: PC_FILES_LIMITS, useValue: limits },
    ],
  });
  TestBed.inject(SessionState).setUser(PERSON);
  const files = TestBed.inject(PcFiles);
  const bring = async (folder: PcFilesFolder = PC_INBOX) => {
    files.bring({ name: 'a.pdf', size: SIZE, onPc: true }, folder);
    await vi.waitFor(() => expect(files.busy()).toBe(false));
  };
  return { pc, files, deliver, bring };
}

describe('PcFiles confirms to the PC what the phone kept', () => {
  afterEach(() => vi.restoreAllMocks());

  it('once the phone has the file, with the transfer that brought it', async () => {
    const { pc, bring } = setup();
    await bring();
    const { transferId } = pc.api.get.mock.calls[0][0];
    const file = { transferId, folder: PC_INBOX, name: 'a.pdf' };
    expect(pc.api.confirm).toHaveBeenCalledExactlyOnceWith(file, SIZE, 'pc-1');
  });

  it('not when the person closed the share sheet', async () => {
    const { pc, deliver, bring } = setup();
    deliver.mockResolvedValueOnce('closed');
    await bring();
    expect(pc.api.confirm).not.toHaveBeenCalled();
  });

  it('a file that waits for a tap is confirmed by the tap', async () => {
    const { pc, files, deliver, bring } = setup();
    deliver.mockResolvedValueOnce('tap');
    await bring();
    expect(pc.api.confirm).not.toHaveBeenCalled();
    await files.save(files.ready()[0]);
    expect(pc.api.confirm).toHaveBeenCalledOnce();
  });

  it('not while the phone fails to save it', async () => {
    const { pc, files, deliver } = setup();
    deliver.mockRejectedValueOnce(new Error());
    files.bring({ name: 'a.pdf', size: SIZE, onPc: true });
    await vi.waitFor(() => expect(files.door()).not.toBeNull());
    files.cancel();
    await new Promise((resolve) => setTimeout(resolve));
    expect(pc.api.confirm).not.toHaveBeenCalled();
  });

  it('a file whole here after a cut is not asked for again: that would confirm it unsaved', async () => {
    const { pc, deliver, bring } = setup();
    // The last confirmation of the channel does not leave.
    const open = pc.channel.open.getMockImplementation()!;
    pc.channel.open.mockImplementationOnce(async (...asked) => {
      const link = await open(...asked);
      const send = link.send.bind(link);
      link.send = (message) => {
        if (parseFilesFrame(message.slice().buffer).offset === SIZE) link.close();
        return send(message);
      };
      return link;
    });
    deliver.mockResolvedValueOnce('closed');
    await bring();
    expect(pc.calls.filter((call) => call.startsWith('get'))).toEqual(['get a.pdf 0']);
    expect(pc.api.confirm).not.toHaveBeenCalled();
  });

  it('only for the folder of the exchange', async () => {
    const { pc, bring } = setup();
    await bring({ root: 'documents', path: [] });
    expect(pc.api.confirm).not.toHaveBeenCalled();
  });

  it('a PC that does not hear it changes nothing for the person', async () => {
    const { pc, files, bring } = setup();
    pc.api.confirm.mockRejectedValueOnce(new Error());
    await bring();
    expect(files.failures()).toEqual([]);
    expect(files.door()).toBeNull();
  });

  it('not with the session of files over, which would ask for the passkey, nor for another account', async () => {
    const { pc, files, deliver, bring } = setup();
    deliver.mockResolvedValue('tap');
    await bring();
    await bring();
    deliver.mockResolvedValue('kept');
    const [first, second] = files.ready();
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + PC_FILES_SESSION_MS);
    await files.save(first);
    vi.restoreAllMocks();
    TestBed.inject(SessionState).setUser({ ...PERSON, id: 'other' });
    await files.save(second);
    expect(deliver).toHaveBeenCalledTimes(4);
    expect(pc.api.confirm).not.toHaveBeenCalled();
  });
});

describe('PcFilesApi confirm', () => {
  const file = { transferId: 'transfer-1', folder: PC_INBOX, name: 'a.pdf' };

  function start() {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    const http = TestBed.inject(HttpTestingController);
    const done = TestBed.inject(PcFilesApi).confirm(file, 9, 'pc-1');
    const request = http.expectOne((sent) => sent.url.endsWith('/files/get'));
    return { http, done, request };
  }

  it('says that nothing is missing, to the PC the file came from', async () => {
    const { http, done, request } = start();
    expect(request.request.body).toEqual({ ...file, offset: 9 });
    expect(request.request.params.get('pcId')).toBe('pc-1');
    request.flush({ offset: 9, size: 9, at: '' });
    await done;
    http.verify();
  });

  it('cancels what the PC would begin again because it no longer knows the transfer', async () => {
    const { http, done, request } = start();
    request.flush({ offset: 0, size: 9, at: '' });
    await vi.waitFor(() => {
      const cancel = http.expectOne((sent) => sent.url.endsWith('/files/cancel'));
      expect(cancel.request.body).toEqual({ targetId: 'transfer-1' });
      cancel.flush(null);
    });
    await done;
    http.verify();
  });
});
