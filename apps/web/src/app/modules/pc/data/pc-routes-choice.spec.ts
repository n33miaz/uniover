import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { paths } from '../../../core/api/generated/schema';
import { PcChoice } from '../../../core/direct/pc-choice';
import { PcHttp } from '../../../core/direct/pc-http';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { SessionState } from '../../../core/session/session-state';
import { PcApi } from './pc-api';
import { PC_INBOX, PcFilesApi } from './pc-files-api';
import { PcShareApi } from './pc-share-api';
import { ScreenExtension } from './screen-extension';

type AnyRoute = Extract<keyof paths, `/api/v1/pc/${string}`>;
/** These name their PC in the path, or in the link: never the chosen one. */
type SharingRoute = Extract<AnyRoute, `/api/v1/pc/${'pcs' | 'share-links'}/${string}`>;
type PcRoute = Exclude<AnyRoute, SharingRoute>;
/** The ones that somebody who got a PC calls. Those of its owner have their callers in `devices/pc-share.spec.ts`. */
type MemberRoute = Extract<
  SharingRoute,
  '/api/v1/pc/pcs/{id}/membership' | '/api/v1/pc/share-links/accept'
>;

const api = () => TestBed.inject(PcApi);
const files = () => TestBed.inject(PcFilesApi);
const FILE = {
  transferId: '0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e01',
  folder: PC_INBOX,
  name: 'a.txt',
};
const http = () => TestBed.inject(PcHttp);
const NOTEBOOK = { id: 'pc-notebook', name: 'Notebook' };

/** Who calls each route of the generated schema: a new route without a caller here does not compile. */
const CALLERS: Record<PcRoute, () => unknown> = {
  '/api/v1/pc/apps/{appId}/launch': () => api().launch('notes'),
  '/api/v1/pc/click': () => api().click('LEFT'),
  '/api/v1/pc/clipboard/read': () => api().readClipboard(),
  '/api/v1/pc/clipboard/write': () => api().writeClipboard('text'),
  '/api/v1/pc/files/access': () => files().access(),
  '/api/v1/pc/files/access/off': () => files().accessOff(null),
  '/api/v1/pc/files/cancel': () => files().cancel(FILE.transferId, null),
  '/api/v1/pc/files/change': () =>
    files().change({ changeId: FILE.transferId, kind: 'folder', folder: null, newName: 'a' }),
  '/api/v1/pc/files/get': () => files().get({ ...FILE, offset: 0 }),
  '/api/v1/pc/files/list': () => files().list(PC_INBOX, 'recent'),
  '/api/v1/pc/files/put': () => files().put({ ...FILE, size: 1 }),
  '/api/v1/pc/files/roots': () => files().roots(),
  '/api/v1/pc/key': () => api().key('ENTER'),
  '/api/v1/pc/key/release': () => api().keyRelease('ALT'),
  '/api/v1/pc/media': () => api().media('PLAY_PAUSE'),
  '/api/v1/pc/now-playing': () => api().nowPlaying(),
  '/api/v1/pc/pointer': () => api().pointer(1, 1),
  '/api/v1/pc/power': () => api().power('LOCK'),
  '/api/v1/pc/power/lid': () => api().lid(),
  '/api/v1/pc/rtc/offer': () => http().offer({}, true).subscribe(),
  '/api/v1/pc/rtc/{sessionId}/candidates': () => session('candidates'),
  '/api/v1/pc/rtc/{sessionId}/close': () => session('close'),
  '/api/v1/pc/rtc/{sessionId}/extend': () =>
    TestBed.inject(ScreenExtension).extend('s1', 'control'),
  '/api/v1/pc/rtc/{sessionId}/usage': () => session('usage'),
  '/api/v1/pc/status': () => TestBed.inject(PcAvailability).refresh(),
  '/api/v1/pc/text': () => api().text('text'),
  '/api/v1/pc/volume': () => api().volume({ level: 10 }),
  '/api/v1/pc/zoom': () => api().zoom(1),
};
const ROUTES = Object.keys(CALLERS) as PcRoute[];

const SHARING: Record<MemberRoute, () => unknown> = {
  '/api/v1/pc/pcs/{id}/membership': () => TestBed.inject(PcShareApi).leave('pc-desk'),
  '/api/v1/pc/share-links/accept': () => TestBed.inject(PcShareApi).accept('segredo'),
};

/** A session route belongs to the PC of its offer. */
function session(action: 'candidates' | 'close' | 'usage'): void {
  http().offer({}, true).subscribe();
  TestBed.inject(HttpTestingController)
    .expectOne((req) => req.url.endsWith('/rtc/offer'))
    .flush({ sessionId: 's1' });
  http().session('s1', action, {}).subscribe();
}

function pcIdOf(route: PcRoute | MemberRoute): string | null {
  void { ...CALLERS, ...SHARING }[route]();
  const pattern = new RegExp(`${route.replace(/\{\w+\}/g, '[^/]+')}$`);
  const { request } = TestBed.inject(HttpTestingController).expectOne((req) =>
    pattern.test(req.url),
  );
  return request.params.get('pcId');
}

describe('routes of the PC module', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    TestBed.inject(SessionState).setUser({
      id: 'person',
      email: 'person@example.com',
      displayName: 'person',
      role: 'owner',
    });
  });
  afterEach(() => localStorage.clear());

  it.each(ROUTES)('%s names the chosen PC', (route) => {
    TestBed.inject(PcChoice).choose(NOTEBOOK);
    expect(pcIdOf(route)).toBe(NOTEBOOK.id);
  });

  it.each(ROUTES)('%s names no PC while none was chosen', (route) => {
    expect(pcIdOf(route)).toBeNull();
  });

  it.each(Object.keys(SHARING) as MemberRoute[])('%s never names the chosen PC', (route) => {
    TestBed.inject(PcChoice).choose(NOTEBOOK);
    expect(pcIdOf(route)).toBeNull();
  });

  it('only the shared door builds an address of the PC module', () => {
    const files = ['src/app/modules/pc', 'src/app/core/direct', 'src/app/modules/devices'].flatMap(
      (folder) =>
        readdirSync(folder, { recursive: true, encoding: 'utf8' })
          .filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts'))
          .map((name) => join(folder, name)),
    );
    expect(files.length).toBeGreaterThan(50);
    const offenders = files.filter(
      (file) => !file.endsWith('pc-http.ts') && /\/v1\/pc[/`'"]/.test(code(file)),
    );
    expect(offenders).toEqual([]);
  });
});

/** The file without its comments, which may name a route. */
function code(file: string): string {
  return readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
}
