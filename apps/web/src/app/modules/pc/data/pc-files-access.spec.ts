import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { DestroyRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  ConnectivityService,
  type ServerState,
} from '../../../core/connectivity/connectivity.service';
import { ResumeGrace } from '../../../core/connectivity/resume-grace';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { createFakePcStore } from '../pc-test-kit';
import { PcFiles } from './pc-files';
import { PC_FILES_ACCESS_CAPABILITY, PcFilesAccess } from './pc-files-access';
import { createFakePcFiles } from './pc-files-test-kit';
import { PcStore } from './pc-store';
import { PC_FILES_CAPABILITY } from './pc-types';

const SINCE = '2027-01-01T12:00:00Z';
const ANSWER = { state: 'on', since: SINCE, at: SINCE };

function setup(
  capabilities: readonly string[] = [PC_FILES_ACCESS_CAPABILITY, PC_FILES_CAPABILITY],
) {
  const store = createFakePcStore();
  store.capabilities.set(capabilities);
  const files = createFakePcFiles();
  files.allowed.set(true);
  const pc = signal('pc-1');
  const serverState = signal<ServerState>('ok');
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: PcStore, useValue: store },
      { provide: PcFiles, useValue: files },
      { provide: PcAvailability, useValue: { inUse: pc } },
      { provide: ConnectivityService, useValue: { serverState } },
    ],
  });
  const access = TestBed.inject(PcFilesAccess);
  const http = TestBed.inject(HttpTestingController);
  /** The page is entered; answers how it is left. */
  const enter = () => {
    const leaving: (() => void)[] = [];
    const page: Pick<DestroyRef, 'onDestroy'> = {
      onDestroy: (run) => {
        leaving.push(run);
        return () => undefined;
      },
    };
    access.visit(page as DestroyRef);
    TestBed.tick();
    return () => leaving.forEach((run) => run());
  };
  const leave = enter();
  const asked = () => http.match((request) => request.url.endsWith('/pc/files/access'));
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve));
    TestBed.tick();
  };
  const offs = () => http.match((request) => request.url.endsWith('/pc/files/access/off'));
  return { access, http, store, files, pc, serverState, asked, offs, settle, enter, leave };
}

describe('PcFilesAccess', () => {
  it('reads since when the files of this PC are on', async () => {
    const { access, asked, settle } = setup();
    expect(access.state()).toBeNull();
    const [request] = asked();
    expect(request.request.method).toBe('GET');
    request.flush(ANSWER);
    await settle();
    expect(access.state()).toMatchObject({ on: true, since: SINCE });
  });

  it('asks nothing of a PC without support, nor for an account without the permission', async () => {
    const { access, asked, offs, files, store, settle } = setup([PC_FILES_CAPABILITY]);
    expect(asked()).toHaveLength(0);
    files.allowed.set(false);
    store.capabilities.set([PC_FILES_ACCESS_CAPABILITY]);
    await settle();
    expect(asked()).toHaveLength(0);
    // Nothing was sent, so it is not told as done.
    await expect(access.turnOff('pc-1')).rejects.toMatchObject({
      trouble: { text: expect.stringContaining('não foram desligados') },
    });
    expect(offs()).toHaveLength(0);
    expect(access.state()).toBeNull();
  });

  it('reads again when the PC starts or stops offering its files, and for another PC', async () => {
    const { access, asked, store, pc, settle } = setup();
    asked()[0].flush(ANSWER);
    await settle();
    // The same list, told again by the heartbeat, asks nothing.
    store.capabilities.set([PC_FILES_ACCESS_CAPABILITY, PC_FILES_CAPABILITY]);
    await settle();
    expect(asked()).toHaveLength(0);
    store.capabilities.set([PC_FILES_ACCESS_CAPABILITY]);
    await settle();
    expect(access.state()).toBeNull();
    asked()[0].flush({ state: 'off', at: SINCE });
    await settle();
    expect(access.state()).toMatchObject({ on: false, since: null });
    pc.set('pc-2');
    await settle();
    // What was read belongs to the other PC.
    expect(access.state()).toBeNull();
    expect(asked()).toHaveLength(1);
  });

  it('a reading that fails shows nothing', async () => {
    const { access, asked, settle } = setup();
    asked()[0].flush(null, { status: 502, statusText: 'x' });
    await settle();
    expect(access.state()).toBeNull();
  });

  it('turns them off, and a slower reading of before does not undo it', async () => {
    const { access, asked, http, settle } = setup();
    const [reading] = asked();
    const off = access.turnOff('pc-1');
    http
      .expectOne((request) => request.url.endsWith('/pc/files/access/off'))
      .flush({ state: 'off', at: SINCE });
    await off;
    reading.flush(ANSWER);
    await settle();
    expect(access.state()).toMatchObject({ on: false });
  });

  it('says when it could not turn them off', async () => {
    const { access, asked, http, settle } = setup();
    asked()[0].flush(ANSWER);
    await settle();
    const off = access.turnOff('pc-1');
    http
      .expectOne((request) => request.url.endsWith('/pc/files/access/off'))
      .flush(null, { status: 503, statusText: 'x' });
    await expect(off).rejects.toBeDefined();
    expect(access.state()).toMatchObject({ on: true });
  });

  const fail = { status: 502, statusText: 'x' };

  it('a reading that failed is done again when the page is entered again', async () => {
    const { access, asked, settle, enter, leave } = setup();
    asked()[0].flush(null, fail);
    await settle();
    expect(access.state()).toBeNull();
    leave();
    await settle();
    expect(asked()).toHaveLength(0);
    enter();
    const again = asked();
    expect(again).toHaveLength(1);
    again[0].flush(ANSWER);
    await settle();
    expect(access.state()).toMatchObject({ on: true, since: SINCE });
  });

  it('reads again when the app, the network or the PC comes back, and only with the page open', async () => {
    const { asked, settle, leave, serverState, store } = setup();
    const grace = TestBed.inject(ResumeGrace);
    asked()[0].flush(null, fail);
    await settle();
    const comeBack = [
      () => grace.begin(),
      async () => {
        serverState.set('offline');
        await settle();
        expect(asked()).toHaveLength(0);
        serverState.set('ok');
      },
      async () => {
        store.phase.set('offline');
        await settle();
        expect(asked()).toHaveLength(0);
        store.phase.set('ready');
      },
    ];
    for (const back of comeBack) {
      await back();
      await settle();
      const again = asked();
      expect(again).toHaveLength(1);
      again[0].flush(null, fail);
      await settle();
    }
    leave();
    for (const back of comeBack) {
      await back();
      await settle();
      expect(asked()).toHaveLength(0);
    }
  });

  it('on again at the PC, with the same capabilities, replaces the off of before', async () => {
    const { access, asked, offs, settle, enter, leave } = setup();
    asked()[0].flush(ANSWER);
    await settle();
    const off = access.turnOff('pc-1');
    offs()[0].flush({ state: 'off', at: SINCE });
    await off;
    expect(access.state()).toMatchObject({ on: false });
    expect(access.turnedOffHere()).toBe(true);
    leave();
    enter();
    asked()[0].flush(ANSWER);
    await settle();
    expect(access.state()).toMatchObject({ on: true });
    expect(access.turnedOffHere()).toBe(false);
  });

  it('the answer of before does not come back with the PC, nor with its capabilities', async () => {
    const { access, asked, pc, store, settle } = setup();
    asked()[0].flush({ state: 'off', at: SINCE });
    await settle();
    pc.set('pc-2');
    await settle();
    pc.set('pc-1');
    await settle();
    expect(access.state()).toBeNull();
    asked().at(-1)!.flush({ state: 'off', at: SINCE });
    await settle();
    expect(access.state()).toMatchObject({ on: false });
    store.capabilities.set([PC_FILES_ACCESS_CAPABILITY]);
    await settle();
    store.capabilities.set([PC_FILES_ACCESS_CAPABILITY, PC_FILES_CAPABILITY]);
    await settle();
    expect(access.state()).toBeNull();
  });

  it('a later reading that fails does not throw away the answer on its way', async () => {
    const { access, asked, settle } = setup();
    const [first] = asked();
    TestBed.inject(ResumeGrace).begin();
    await settle();
    asked()[0].flush(null, fail);
    await settle();
    first.flush(ANSWER);
    await settle();
    expect(access.state()).toMatchObject({ on: true });
  });

  it('a reading asked while they are being turned off does not say that they are on', async () => {
    const { access, asked, offs, settle, store } = setup();
    asked()[0].flush(ANSWER);
    await settle();
    const off = access.turnOff('pc-1');
    // The PC already says that it no longer offers them, and the page reads again.
    store.capabilities.set([PC_FILES_ACCESS_CAPABILITY]);
    await settle();
    const [reading] = asked();
    offs()[0].flush({ state: 'off', at: SINCE });
    await off;
    reading.flush(ANSWER);
    await settle();
    expect(access.state()).toMatchObject({ on: false });
  });

  it('turns off only the PC it was asked for, by its name', async () => {
    const { access, asked, offs, pc, settle } = setup();
    asked()[0].flush(ANSWER);
    await settle();
    pc.set('pc-2');
    await settle();
    await expect(access.turnOff('pc-1')).rejects.toBeDefined();
    expect(offs()).toHaveLength(0);
    const off = access.turnOff('pc-2');
    const [sent] = offs();
    expect(sent.request.params.get('pcId')).toBe('pc-2');
    sent.flush({ state: 'off', at: SINCE });
    await off;
    pc.set('pc-1');
    await settle();
    expect(access.turnedOffHere()).toBe(false);
  });
});
