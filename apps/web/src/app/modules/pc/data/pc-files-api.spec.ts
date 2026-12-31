import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { components } from '../../../core/api/generated/schema';
import { PcFilesApi, PcFilesFolder, PcFilesPut, PcFilesGet } from './pc-files-api';

type Schemas = components['schemas'];
type PcFilesRoots = Schemas['PcFilesRoots'];
type PcFilesPage = Schemas['PcFilesPage'];
type PcFilesChangeRequest = Schemas['PcFilesChangeRequest'];
type PcFilesPutReady = Schemas['PcFilesPutReady'];
type PcFilesGetReady = Schemas['PcFilesGetReady'];

const ROOTS_URL = '/api/v1/pc/files/roots';
const LIST_URL = '/api/v1/pc/files/list';
const CHANGE_URL = '/api/v1/pc/files/change';
const PUT_URL = '/api/v1/pc/files/put';
const GET_URL = '/api/v1/pc/files/get';
const CANCEL_URL = '/api/v1/pc/files/cancel';

const SAMPLE_ROOTS: PcFilesRoots = {
  at: '2026-01-01T00:00:00.000Z',
  roots: [
    { id: 'inbox', label: 'Inbox' },
    { id: 'documents', label: 'Documents' },
  ],
};

const SAMPLE_FOLDER: PcFilesFolder = { root: 'inbox', path: ['Documents'] };
const SAMPLE_CHANGE: PcFilesChangeRequest = {
  changeId: '0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e00',
  kind: 'folder',
  folder: { root: 'inbox', path: ['Documents'] },
  names: ['new-folder'],
};

const SAMPLE_PUT: PcFilesPut = {
  transferId: '0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e01',
  folder: SAMPLE_FOLDER,
  name: 'test.txt',
  size: 1024,
};

const SAMPLE_GET: PcFilesGet = {
  transferId: '0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e02',
  folder: SAMPLE_FOLDER,
  name: 'test.txt',
  offset: 512,
};

const SAMPLE_PUT_READY: PcFilesPutReady = {
  transferId: '0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e01',
  offset: 512,
};

const SAMPLE_GET_READY: PcFilesGetReady = {
  transferId: '0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e02',
  offset: 512,
  size: 1024,
};

describe('PcFilesApi roots', () => {
  let api: PcFilesApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(PcFilesApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('gets the roots with the operation header', async () => {
    const getting = api.roots();
    const request = http.expectOne({ method: 'GET', url: ROOTS_URL });
    expect(request.request.headers.get('X-Operation-Id')).toMatch(/^[0-9a-f]{16}$/);
    request.flush(SAMPLE_ROOTS);
    expect(await getting).toEqual(SAMPLE_ROOTS);
  });
});

describe('PcFilesApi list', () => {
  let api: PcFilesApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(PcFilesApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  const SAMPLE_PAGE: PcFilesPage = {
    at: '2026-01-01T00:00:00.000Z',
    folder: { root: 'inbox', path: ['Documents'] },
    items: [
      {
        kind: 'file',
        name: 'a.txt',
        size: 100,
        modifiedAt: '2026-01-01T00:00:00.000Z',
        onPc: true,
      },
      { kind: 'folder', name: 'sub', size: 0, modifiedAt: '2026-01-01T00:00:00.000Z', onPc: true },
    ],
  };

  it('lists a folder by name order without cursor', async () => {
    const listing = api.list(SAMPLE_FOLDER, 'name');
    const request = http.expectOne({ method: 'POST', url: LIST_URL });
    expect(request.request.headers.get('X-Operation-Id')).toMatch(/^[0-9a-f]{16}$/);
    expect(request.request.body).toEqual({ folder: SAMPLE_FOLDER, order: 'name' });
    request.flush(SAMPLE_PAGE);
    expect(await listing).toEqual(SAMPLE_PAGE);
  });

  it('lists a folder by recent order without cursor', async () => {
    const listing = api.list(SAMPLE_FOLDER, 'recent');
    const request = http.expectOne({ method: 'POST', url: LIST_URL });
    expect(request.request.body).toEqual({ folder: SAMPLE_FOLDER, order: 'recent' });
    request.flush(SAMPLE_PAGE);
    expect(await listing).toEqual(SAMPLE_PAGE);
  });

  it('includes the cursor when provided', async () => {
    const listing = api.list(SAMPLE_FOLDER, 'name', 'cursor-123');
    const request = http.expectOne({ method: 'POST', url: LIST_URL });
    expect(request.request.body).toEqual({
      folder: SAMPLE_FOLDER,
      order: 'name',
      cursor: 'cursor-123',
    });
    request.flush(SAMPLE_PAGE);
    expect(await listing).toEqual(SAMPLE_PAGE);
  });

  it('includes the cursor as null when explicitly passed as null', async () => {
    const listing = api.list(SAMPLE_FOLDER, 'name', null);
    const request = http.expectOne({ method: 'POST', url: LIST_URL });
    expect(request.request.body).toEqual({ folder: SAMPLE_FOLDER, order: 'name' });
    request.flush(SAMPLE_PAGE);
    expect(await listing).toEqual(SAMPLE_PAGE);
  });
});

describe('PcFilesApi change', () => {
  let api: PcFilesApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(PcFilesApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('sends the change with the operation header', async () => {
    const changing = api.change(SAMPLE_CHANGE);
    const request = http.expectOne({ method: 'POST', url: CHANGE_URL });
    expect(request.request.headers.get('X-Operation-Id')).toMatch(/^[0-9a-f]{16}$/);
    expect(request.request.body).toEqual(SAMPLE_CHANGE);
    request.flush(null, { status: 204, statusText: 'No Content' });
    await changing;
  });

  it('propagates errors from the server', async () => {
    const changing = api.change(SAMPLE_CHANGE);
    const request = http.expectOne({ method: 'POST', url: CHANGE_URL });
    request.flush(null, { status: 500, statusText: 'Internal Server Error' });
    await expect(changing).rejects.toBeDefined();
  });
});

describe('PcFilesApi put', () => {
  let api: PcFilesApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(PcFilesApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('begins a put and returns the offset as a number', async () => {
    const putting = api.put(SAMPLE_PUT);
    const request = http.expectOne({ method: 'POST', url: PUT_URL });
    expect(request.request.headers.get('X-Operation-Id')).toMatch(/^[0-9a-f]{16}$/);
    expect(request.request.body).toEqual(SAMPLE_PUT);
    request.flush(SAMPLE_PUT_READY);
    expect(await putting).toEqual({ offset: 512 });
  });

  it('converts the offset from string to number when the server returns it as string', async () => {
    const stringReady = { ...SAMPLE_PUT_READY, offset: '512' };
    const putting = api.put(SAMPLE_PUT);
    const request = http.expectOne({ method: 'POST', url: PUT_URL });
    request.flush(stringReady);
    expect(await putting).toEqual({ offset: 512 });
  });

  it('propagates errors from the server', async () => {
    const putting = api.put(SAMPLE_PUT);
    const request = http.expectOne({ method: 'POST', url: PUT_URL });
    request.flush(null, { status: 409, statusText: 'Conflict' });
    await expect(putting).rejects.toBeDefined();
  });
});

describe('PcFilesApi get', () => {
  let api: PcFilesApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(PcFilesApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('begins a get and returns offset and size as numbers', async () => {
    const getting = api.get(SAMPLE_GET);
    const request = http.expectOne({ method: 'POST', url: GET_URL });
    expect(request.request.headers.get('X-Operation-Id')).toMatch(/^[0-9a-f]{16}$/);
    expect(request.request.body).toEqual(SAMPLE_GET);
    request.flush(SAMPLE_GET_READY);
    expect(await getting).toEqual({ offset: 512, size: 1024 });
  });

  it('converts offset and size from strings to numbers when the server returns them as strings', async () => {
    const stringReady = { ...SAMPLE_GET_READY, offset: '512', size: '1024' };
    const getting = api.get(SAMPLE_GET);
    const request = http.expectOne({ method: 'POST', url: GET_URL });
    request.flush(stringReady);
    expect(await getting).toEqual({ offset: 512, size: 1024 });
  });

  it('propagates errors from the server', async () => {
    const getting = api.get(SAMPLE_GET);
    const request = http.expectOne({ method: 'POST', url: GET_URL });
    request.flush(null, { status: 404, statusText: 'Not Found' });
    await expect(getting).rejects.toBeDefined();
  });
});

describe('PcFilesApi cancel', () => {
  let api: PcFilesApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(PcFilesApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('cancels with targetId and no pc header when pc is null', async () => {
    const cancelling = api.cancel('target-123', null);
    const request = http.expectOne({ method: 'POST', url: CANCEL_URL });
    expect(request.request.headers.get('X-Operation-Id')).toMatch(/^[0-9a-f]{16}$/);
    expect(request.request.headers.has('pc')).toBe(false);
    expect(request.request.body).toEqual({ targetId: 'target-123' });
    request.flush(null, { status: 204, statusText: 'No Content' });
    await cancelling;
  });

  it('cancels with targetId and includes the pc as query parameter when pc is provided', async () => {
    const cancelling = api.cancel('target-123', 'pc-456');
    const request = http.expectOne({ method: 'POST', url: `${CANCEL_URL}?pcId=pc-456` });
    expect(request.request.headers.get('X-Operation-Id')).toMatch(/^[0-9a-f]{16}$/);
    expect(request.request.body).toEqual({ targetId: 'target-123' });
    request.flush(null, { status: 204, statusText: 'No Content' });
    await cancelling;
  });

  it('escapes reserved characters of the pc id in the query', async () => {
    const cancelling = api.cancel('target-123', 'desk&all#1+2 3');
    const request = http.expectOne({ method: 'POST' });
    expect(request.request.urlWithParams).toBe(`${CANCEL_URL}?pcId=desk%26all%231%2B2%203`);
    request.flush(null, { status: 204, statusText: 'No Content' });
    await cancelling;
  });

  it('propagates errors from the server', async () => {
    const cancelling = api.cancel('target-123', 'pc-456');
    const request = http.expectOne({ method: 'POST', url: `${CANCEL_URL}?pcId=pc-456` });
    request.flush(null, { status: 404, statusText: 'Not Found' });
    await expect(cancelling).rejects.toBeDefined();
  });
});
