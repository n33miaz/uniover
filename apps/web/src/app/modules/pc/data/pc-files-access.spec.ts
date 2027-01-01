import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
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
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: PcStore, useValue: store },
      { provide: PcFiles, useValue: files },
      { provide: PcAvailability, useValue: { inUse: pc } },
    ],
  });
  const access = TestBed.inject(PcFilesAccess);
  const http = TestBed.inject(HttpTestingController);
  TestBed.tick();
  const asked = () => http.match((request) => request.url.endsWith('/pc/files/access'));
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve));
    TestBed.tick();
  };
  return { access, http, store, files, pc, asked, settle };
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
    const { access, asked, files, store, settle } = setup([PC_FILES_CAPABILITY]);
    expect(asked()).toHaveLength(0);
    files.allowed.set(false);
    store.capabilities.set([PC_FILES_ACCESS_CAPABILITY]);
    await settle();
    expect(asked()).toHaveLength(0);
    await access.turnOff();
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
    const off = access.turnOff();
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
    const off = access.turnOff();
    http
      .expectOne((request) => request.url.endsWith('/pc/files/access/off'))
      .flush(null, { status: 503, statusText: 'x' });
    await expect(off).rejects.toBeDefined();
    expect(access.state()).toMatchObject({ on: true });
  });
});
