import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionState } from '../session/session-state';
import { DirectSignaling } from './direct-channel';
import { PcChoice } from './pc-choice';
import { PcHttp, pcUrl } from './pc-http';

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
