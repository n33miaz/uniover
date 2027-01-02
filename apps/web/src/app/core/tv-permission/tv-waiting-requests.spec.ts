import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../session/session-state';
import { TvWaitingRequests, WAITING_GAP_MS, WAITING_REQUEST_MS } from './tv-waiting-requests';

describe('TvWaitingRequests', () => {
  const account = signal<string | null>('ana');
  const clear = () =>
    ['ana', 'bia'].forEach((id) => localStorage.removeItem(`uniover.tv.waiting.${id}`));

  /** A page opened now, as after a reload. */
  function open(lifeMs?: number): TvWaitingRequests {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: SessionState, useValue: { accountId: account } },
        ...(lifeMs === undefined ? [] : [{ provide: WAITING_REQUEST_MS, useValue: lifeMs }]),
      ],
    });
    return TestBed.inject(TvWaitingRequests);
  }

  beforeEach(() => {
    clear();
    account.set('ana');
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
  });
  afterEach(() => {
    vi.useRealTimers();
    clear();
  });

  it('keeps a request for 24 hours, also after a reload', () => {
    open().keep({ tvId: 'tv-1', name: 'Sala' });
    expect(open().all()).toEqual([{ tvId: 'tv-1', name: 'Sala', until: 1_000_000 + 86_400_000 }]);
  });

  it('takes the time to wait as a parameter', () => {
    const requests = open(5000);
    requests.keep({ tvId: 'tv-1', name: 'Sala' });
    vi.setSystemTime(1_005_000);
    expect(requests.take('tv-1')).toBe(false);
    expect(requests.all()).toHaveLength(1);
  });

  it('has one request for each TV, and a second one does not change the end', () => {
    const requests = open();
    requests.keep({ tvId: 'tv-1', name: 'Sala' });
    requests.keep({ tvId: 'tv-2', nativeId: 'n-2', name: 'Quarto' });
    vi.setSystemTime(1_060_000);
    requests.keep({ tvId: 'tv-1', name: 'Sala Nova' });
    expect(requests.all().map(({ tvId }) => tvId)).toEqual(['tv-2', 'tv-1']);
    expect(requests.all()[1]).toMatchObject({ name: 'Sala Nova', until: 1_000_000 + 86_400_000 });
  });

  it('starts again when the person asks after the end', () => {
    const requests = open(5000);
    requests.keep({ tvId: 'tv-1', name: 'Sala' });
    vi.setSystemTime(1_010_000);
    requests.keep({ tvId: 'tv-1', name: 'Sala' });
    expect(requests.take('tv-1')).toBe(true);
  });

  it('gives one turn at a time, also to another page', () => {
    const requests = open();
    requests.keep({ tvId: 'tv-1', name: 'Sala' });
    expect(requests.take('tv-1')).toBe(true);
    expect(requests.take('tv-1')).toBe(false);
    expect(open().take('tv-1')).toBe(false);
    vi.setSystemTime(1_000_000 + WAITING_GAP_MS);
    expect(open().take('tv-1')).toBe(true);
  });

  it('gives the turn back when the TV got nothing', () => {
    const requests = open();
    requests.keep({ tvId: 'tv-1', name: 'Sala' });
    requests.take('tv-1');
    requests.giveBack('tv-1');
    expect(requests.take('tv-1')).toBe(true);
  });

  it('never brings back a request that was given up', () => {
    const requests = open();
    requests.keep({ tvId: 'tv-1', name: 'Sala' });
    requests.end('tv-1');
    requests.giveBack('tv-1');
    expect(requests.take('tv-1')).toBe(false);
    expect(open().all()).toEqual([]);
  });

  it('shows nothing of one account to another', () => {
    const requests = open();
    requests.keep({ tvId: 'tv-1', name: 'Sala' });
    account.set('bia');
    expect(requests.all()).toEqual([]);
    expect(requests.take('tv-1')).toBe(false);
    account.set('ana');
    expect(requests.all()).toHaveLength(1);
  });

  it.each(['{', '{}', '[1,{"tvId":"tv-1"}]'])('ignores a broken text: %s', (text) => {
    localStorage.setItem('uniover.tv.waiting.ana', text);
    expect(open().all()).toEqual([]);
  });
});
