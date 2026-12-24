import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionState } from '../session/session-state';
import { QUIET_DROP_MS } from '../status/quiet-drop';
import { DirectSignaling } from './direct-channel';
import { PcChoice } from './pc-choice';
import { PcHttp, pcUrl } from './pc-http';
import { PcReturn } from './pc-return';

const DESK = { id: 'pc-desk', name: 'Desk' };
const NOTEBOOK = { id: 'pc-notebook', name: 'Notebook' };
const ANSWER = { sessionId: 's1', sdp: 'ANSWER', token: 't' };

function setup() {
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: SessionState, useValue: { accountId: signal('a').asReadonly() } },
    ],
  });
  const http = TestBed.inject(HttpTestingController);
  const sent = (path: string) => http.expectOne((request) => request.url === pcUrl(path));
  return { http, sent, choice: TestBed.inject(PcChoice), pc: TestBed.inject(PcHttp) };
}

describe('PcHttp', () => {
  afterEach(() => {
    TestBed.inject(HttpTestingController).verify();
    localStorage.clear();
  });

  it('sends exactly the same request as before while nothing is chosen', () => {
    const { http, pc } = setup();
    pc.get('status').subscribe();
    expect(http.expectOne(pcUrl('status')).request.params.keys()).toEqual([]);
    pc.post('click', { button: 'LEFT' }, { keepalive: true, headers: { 'X-Op': '1' } }).subscribe();
    const { request } = http.expectOne(pcUrl('click'));
    expect(request.urlWithParams).toBe(pcUrl('click'));
    expect(request.keepalive).toBe(true);
    expect(request.headers.get('X-Op')).toBe('1');
  });

  it('names the chosen PC in every request, unless the caller names another one or none', () => {
    const { sent, choice, pc } = setup();
    choice.choose(NOTEBOOK);
    pc.get('status').subscribe();
    expect(sent('status').request.params.get('pcId')).toBe(NOTEBOOK.id);
    pc.post('key/release', {}, { pc: DESK.id }).subscribe();
    expect(sent('key/release').request.params.get('pcId')).toBe(DESK.id);
    pc.get('status', { pc: null }).subscribe();
    expect(sent('status').request.params.has('pcId')).toBe(false);
  });

  describe('the state of a PC while the server is replaced', () => {
    const PC = {
      available: true,
      online: true,
      agentId: DESK.id,
      capabilities: ['pc.rtc.v1', 'pc.screen.v1'],
      pcs: [{ agentId: DESK.id, name: 'Desk', online: true, current: true }],
    };
    /** What a server that has just started says until the PC reaches it. */
    const UNKNOWN = { available: false, online: false, apps: [], capabilities: [] };

    beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
    afterEach(() => vi.useRealTimers());

    function reader() {
      const { sent, choice, pc } = setup();
      const read = (body: object) => {
        let got: unknown;
        pc.get('status').subscribe((value) => (got = value));
        sent('status').flush(body);
        return got;
      };
      return { read, sent, choice, pc, comeback: TestBed.inject(PcReturn) };
    }

    it.each([
      ['no PC at all', UNKNOWN],
      ['the PC with nothing declared', { ...PC, capabilities: [] }],
      [
        'another PC, the first to come back',
        {
          ...PC,
          agentId: NOTEBOOK.id,
          pcs: [{ agentId: NOTEBOOK.id, name: 'Notebook', online: true, current: true }],
        },
      ],
    ])('a new server that answers %s is waited for, up to the quiet time', (_, answer) => {
      const { read, comeback } = reader();
      expect(read(PC)).toEqual(PC);
      expect(read(answer)).toEqual(PC);
      expect(comeback.waiting).toBe(true);
      vi.setSystemTime(Date.now() + QUIET_DROP_MS - 1);
      expect(read(answer)).toEqual(PC);
      vi.setSystemTime(Date.now() + 1);
      expect(read(answer)).toEqual(answer);
      expect(comeback.waiting).toBe(false);
    });

    it('the PC that comes back ends the wait', () => {
      const { read, comeback } = reader();
      read(PC);
      read(UNKNOWN);
      const back = { ...PC, name: 'Desk' };
      expect(read(back)).toEqual(back);
      expect(comeback.waiting).toBe(false);
    });

    it('a PC the server knew and saw leave is off at once', () => {
      const { read } = reader();
      read(PC);
      const off = { ...PC, online: false, capabilities: [] };
      expect(read(off)).toEqual(off);
      expect(read(UNKNOWN)).toEqual(UNKNOWN);
    });

    it('a PC never seen connected here, or an access that is gone, is never held', () => {
      const { read, comeback } = reader();
      expect(read(UNKNOWN)).toEqual(UNKNOWN);
      read(PC);
      comeback.giveUp();
      expect(read(UNKNOWN)).toEqual(UNKNOWN);
    });

    it('a PC the account no longer has (404) is never held', () => {
      const { read, sent, pc } = reader();
      read(PC);
      pc.get('status').subscribe({ error: () => undefined });
      sent('status').flush({}, { status: 404, statusText: 'Not Found' });
      expect(read(UNKNOWN)).toEqual(UNKNOWN);
    });
  });

  it('keeps an open session on the PC it was opened on', async () => {
    const { sent, choice, pc } = setup();
    choice.choose(DESK);
    const signaling = TestBed.inject(DirectSignaling);
    const opening = signaling.offer('OFFER');
    const offer = sent('rtc/offer');
    expect(offer.request.params.get('pcId')).toBe(DESK.id);
    choice.choose(NOTEBOOK);
    offer.flush(ANSWER);
    await opening;

    pc.session('s1', 'usage', { totalSeconds: 1 }).subscribe();
    expect(sent('rtc/s1/usage').request.params.get('pcId')).toBe(DESK.id);
    void signaling.close('s1', true);
    const close = sent('rtc/s1/close').request;
    expect(close.params.get('pcId')).toBe(DESK.id);
    expect(close.keepalive).toBe(true);
  });

  it('a session opened before any choice, or only for the TV, never names a PC', async () => {
    const { sent, choice } = setup();
    const signaling = TestBed.inject(DirectSignaling);
    const before = signaling.offer('OFFER');
    sent('rtc/offer').flush(ANSWER);
    await before;
    choice.choose(NOTEBOOK);
    void signaling.close('s1');
    expect(sent('rtc/s1/close').request.params.has('pcId')).toBe(false);

    const tv = signaling.offer('OFFER', { scopes: ['tv'], tvId: 'tv-1' });
    const offer = sent('rtc/offer');
    expect(offer.request.params.has('pcId')).toBe(false);
    offer.flush({ ...ANSWER, sessionId: 's2' });
    await tv;
    void signaling.close('s2');
    expect(sent('rtc/s2/close').request.params.has('pcId')).toBe(false);
  });

  it('names the chosen PC in an offer of the live screen', () => {
    const { sent, choice } = setup();
    choice.choose(NOTEBOOK);
    void TestBed.inject(DirectSignaling)
      .offer('OFFER', { scopes: ['screen'], tvId: null, parentSessionId: 's1' })
      .catch(() => undefined);
    expect(sent('rtc/offer').request.params.get('pcId')).toBe(NOTEBOOK.id);
  });
});
