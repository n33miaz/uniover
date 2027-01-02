import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionState } from '../session/session-state';
import { StreamService, type StreamEvent } from '../sse/stream.service';
import { PC_RTC_CAPABILITY } from './direct-messages';
import { PRESENCE_CHANGE, PRESENCE_PATH, PRESENCE_SNAPSHOT, PcArrival } from './pc-arrival';

const DESK = 'pc-desk';
const OLD = '2027-01-01T10:00:00Z';
const NEW = '2027-01-01T10:00:26Z';

describe('PcArrival', () => {
  let events: Subject<StreamEvent>;
  const role = signal<'owner' | 'guest' | null>('owner');
  const back = vi.fn();
  const open = vi.fn();

  const tell = (type: string, ...agents: unknown[]) =>
    events.next({ type, data: JSON.stringify({ agents }), lastEventId: '' });
  const pc = (connectedSince: string | null, ready = true, agentId = DESK) => ({
    agentId,
    connected: connectedSince !== null,
    connectedSince,
    capabilities: ready ? [PC_RTC_CAPABILITY] : [],
  });
  const watch = (id: string | null = null) => TestBed.inject(PcArrival).watch(() => id, back);
  const settled = () => new Promise((done) => setTimeout(done));

  beforeEach(() => {
    events = new Subject();
    role.set('owner');
    back.mockReset();
    open.mockReset().mockImplementation(() => events);
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: StreamService, useValue: { open } },
        { provide: SessionState, useValue: { role } },
      ],
    });
  });

  it('tells a return once, when the PC says what it can do', async () => {
    watch();
    expect(open).toHaveBeenCalledExactlyOnceWith(PRESENCE_PATH, [
      PRESENCE_SNAPSHOT,
      PRESENCE_CHANGE,
    ]);
    tell(PRESENCE_SNAPSHOT, pc(OLD));
    tell(PRESENCE_CHANGE, pc(NEW, false));
    await settled();
    expect(back).not.toHaveBeenCalled();
    tell(PRESENCE_CHANGE, pc(NEW));
    tell(PRESENCE_CHANGE, { ...pc(NEW), health: 'slow' });
    await settled();
    expect(back).toHaveBeenCalledOnce();
  });

  it('says nothing of a PC that did not go away', async () => {
    watch();
    tell(PRESENCE_SNAPSHOT, pc(OLD));
    tell(PRESENCE_CHANGE, { ...pc(OLD), health: 'slow' });
    tell(PRESENCE_SNAPSHOT, pc(OLD));
    await settled();
    expect(back).not.toHaveBeenCalled();
  });

  it.each([
    ['was off', [pc(null)]],
    ['was still starting', [pc(NEW, false)]],
    ['was not known yet', []],
  ])('tells the return of a PC that %s when the connection opened', async (_, agents) => {
    watch();
    tell(PRESENCE_SNAPSHOT, ...agents);
    tell(PRESENCE_CHANGE, pc(NEW));
    await settled();
    expect(back).toHaveBeenCalledOnce();
  });

  it('tells only the PC in use, and asks for the list of PCs once', async () => {
    watch('id-desk');
    tell(PRESENCE_SNAPSHOT, pc(OLD), pc(OLD, true, 'pc-notebook'));
    tell(PRESENCE_CHANGE, pc(NEW, true, 'pc-notebook'));
    TestBed.inject(HttpTestingController)
      .expectOne('/api/v1/devices/agents')
      .flush([
        { id: 'id-desk', slug: DESK },
        { id: 'id-notebook', slug: 'pc-notebook' },
      ]);
    await settled();
    expect(back).not.toHaveBeenCalled();
    tell(PRESENCE_CHANGE, pc(NEW));
    await settled();
    expect(back).toHaveBeenCalledOnce();
    TestBed.inject(HttpTestingController).verify();
  });

  it('leaves the usual waits when the list of PCs does not come', async () => {
    watch('id-desk');
    tell(PRESENCE_SNAPSHOT, pc(OLD));
    tell(PRESENCE_CHANGE, pc(NEW));
    TestBed.inject(HttpTestingController)
      .expectOne('/api/v1/devices/agents')
      .flush(null, { status: 503, statusText: 'unavailable' });
    await settled();
    expect(back).not.toHaveBeenCalled();
  });

  it('closes the connection when it is no longer needed', () => {
    const stop = watch();
    expect(events.observed).toBe(true);
    stop();
    expect(events.observed).toBe(false);
  });

  it.each(['guest', null] as const)('opens nothing for the role %s', (other) => {
    role.set(other);
    watch()();
    expect(open).not.toHaveBeenCalled();
  });

  it.each(['', 'null', '{}', '{"agents":[null,{"agentId":1}]}'])(
    'ignores a body out of format: %s',
    async (data) => {
      watch();
      events.next({ type: PRESENCE_CHANGE, data, lastEventId: '' });
      await settled();
      expect(back).not.toHaveBeenCalled();
    },
  );
});
