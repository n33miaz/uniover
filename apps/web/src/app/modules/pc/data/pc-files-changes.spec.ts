import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ConnectivityService } from '../../../core/connectivity/connectivity.service';
import { PcChoice } from '../../../core/direct/pc-choice';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { UnsavedWork } from '../../../core/pwa/unsaved-work';
import { SessionState } from '../../../core/session/session-state';
import { PcFilesApi, type PcFilesFolder } from './pc-files-api';
import { PC_FILES_LIMITS } from './pc-files';
import { PcFilesChanges, rawLength } from './pc-files-changes';
import { FakeFolders, apiProblem, held, noAnswer, refusedBy, tooLate } from './pc-files-test-kit';

const DOCS: PcFilesFolder = { root: 'docs', path: [] };
const PHOTOS: PcFilesFolder = { root: 'docs', path: ['Fotos'] };
const PERSON = {
  id: 'person',
  email: 'person@example.com',
  displayName: 'p',
  role: 'owner' as const,
};
const fails = (error: unknown) => () => Promise.reject(error);

function setup(limits: Record<string, unknown> = {}) {
  const pc = new FakeFolders();
  const serverState = signal<'ok' | 'offline'>('ok');
  TestBed.configureTestingModule({
    providers: [
      { provide: PcFilesApi, useValue: pc.api },
      { provide: PcAvailability, useValue: { inUse: () => 'pc-1' } },
      { provide: ConnectivityService, useValue: { serverState } },
      {
        provide: PC_FILES_LIMITS,
        useValue: {
          changeNames: 100,
          changeBytes: 60 * 1024,
          changeRetryMs: [0, 0, 0],
          approvalPollMs: 0,
          approvalPolls: 3,
          ...limits,
        },
      },
    ],
  });
  TestBed.inject(SessionState).setUser(PERSON);
  return { pc, serverState, changes: TestBed.inject(PcFilesChanges) };
}
const names = (count: number, name = (index: number) => `${index}.txt`) =>
  Array.from({ length: count }, (_, index) => name(index));

describe('PcFilesChanges', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  it('sends one change with an id of its own, and tells it while the PC works', async () => {
    const { pc, changes } = setup();
    const answer = held();
    pc.changeAnswers.push(() => answer.promise);
    const end = changes.run({ kind: 'copy', folder: DOCS, names: ['a'], to: PHOTOS });
    expect(changes.working()).toMatchObject({ kind: 'copy', count: 1, waiting: null });
    expect(TestBed.inject(UnsavedWork).reasons()).toContain('live');
    answer.resolve();
    expect(await end).toEqual({ kind: 'done' });
    expect(changes.working()).toBeNull();
    const [change] = pc.changes;
    expect(change).toMatchObject({ kind: 'copy', folder: DOCS, names: ['a'], to: PHOTOS });
    expect(change.changeId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('asks again with the same id when the PC did not end in time', async () => {
    const { pc, changes } = setup();
    pc.changeAnswers.push(fails(tooLate()), fails(tooLate()));
    expect(await changes.run({ kind: 'recycle', folder: DOCS, names: ['a'] })).toEqual({
      kind: 'done',
    });
    expect(pc.changes).toHaveLength(3);
    expect(new Set(pc.changes.map(({ changeId }) => changeId)).size).toBe(1);
  });

  it('gives up after the last wait, and says that the PC may still be working', async () => {
    const { pc, changes } = setup();
    pc.changeAnswers.push(...Array.from({ length: 4 }, () => fails(tooLate())));
    const end = await changes.run({ kind: 'recycle', folder: DOCS, names: ['a'] });
    expect(end).toMatchObject({
      kind: 'refused',
      trouble: { kind: 'again', text: 'O PC ainda não terminou. Confira a pasta daqui a pouco.' },
    });
    expect(pc.changes).toHaveLength(4);
  });

  it('a lost connection waits, and the same id goes on as soon as it returns', async () => {
    const { pc, changes, serverState } = setup({ changeRetryMs: [60_000] });
    pc.changeAnswers.push(async () => {
      serverState.set('offline');
      throw noAnswer();
    });
    const end = changes.run({ kind: 'recycle', folder: DOCS, names: ['a'] });
    await vi.waitFor(() => expect(changes.working()?.waiting).toBe('connection'));
    TestBed.tick();
    serverState.set('ok');
    TestBed.tick();
    expect(await end).toEqual({ kind: 'done' });
    expect(pc.changes[1].changeId).toBe(pc.changes[0].changeId);
  });

  it('waits for the yes of the owner and goes on by itself, up to a limit', async () => {
    const { pc, changes } = setup({ changeRetryMs: [] });
    const pending = () => fails(apiProblem(403, 'pc-device-pending'));
    pc.changeAnswers.push(pending(), pending());
    expect(await changes.run({ kind: 'recycle', folder: DOCS, names: ['a'] })).toEqual({
      kind: 'done',
    });
    pc.changeAnswers.push(pending(), pending(), pending(), pending());
    expect(await changes.run({ kind: 'recycle', folder: DOCS, names: ['a'] })).toMatchObject({
      kind: 'refused',
      trouble: { kind: 'pending', text: 'Aceite no PC para continuar.' },
    });
  });

  it('a larger selection goes in parts of 100, each with its id, one after the other', async () => {
    const { pc, changes } = setup();
    const answer = held();
    pc.changeAnswers.push(() => answer.promise);
    const all = names(250);
    const end = changes.run({ kind: 'move', folder: DOCS, names: all, to: PHOTOS });
    expect(changes.working()?.count).toBe(250);
    await vi.waitFor(() => expect(pc.changes).toHaveLength(1));
    answer.resolve();
    expect(await end).toEqual({ kind: 'done' });
    expect(pc.changes.map((change) => change.names?.length)).toEqual([100, 100, 50]);
    expect(pc.changes.flatMap((change) => change.names)).toEqual(all);
    expect(new Set(pc.changes.map(({ changeId }) => changeId)).size).toBe(3);
  });

  it('no part passes the 60 KB the API takes, counted as the API writes them', async () => {
    const { pc, changes } = setup();
    const long = names(100, (index) => `${index}-${'ç'.repeat(200)}`);
    await changes.run({ kind: 'copy', folder: DOCS, names: long, to: PHOTOS });
    expect(pc.changes.length).toBeGreaterThan(1);
    expect(pc.changes.flatMap((change) => change.names)).toEqual(long);
    for (const change of pc.changes) expect(rawLength(change)).toBeLessThanOrEqual(60 * 1024);
    expect(rawLength('aç&"')).toBe('"a\\u00E7\\u0026\\u0022"'.length);
  });

  it('an error stops the parts that are left, and tells which names were not taken', async () => {
    const { pc, changes } = setup({ changeNames: 2 });
    pc.changeAnswers.push(async () => undefined, fails(refusedBy('exists')));
    const end = await changes.run({ kind: 'copy', folder: DOCS, names: names(5), to: PHOTOS });
    expect(end).toMatchObject({
      kind: 'refused',
      trouble: { reason: 'exists' },
      left: ['2.txt', '3.txt', '4.txt'],
    });
    expect(pc.changes).toHaveLength(2);
  });

  it('its own cancel tells no error: the PC answers `changed`, and no other part goes', async () => {
    const { pc, changes } = setup({ changeNames: 1 });
    const answer = held();
    pc.changeAnswers.push(() => answer.promise);
    const end = changes.run({ kind: 'copy', folder: DOCS, names: ['a', 'b'], to: PHOTOS });
    await vi.waitFor(() => expect(pc.changes).toHaveLength(1));
    changes.cancel();
    expect(changes.working()?.cancelling).toBe(true);
    answer.reject(refusedBy('changed'));
    expect(await end).toEqual({ kind: 'cancelled' });
    expect(pc.cancelled).toEqual([pc.changes[0].changeId]);
    expect(pc.api.cancel.mock.calls[0]).toEqual([pc.changes[0].changeId, 'pc-1']);
    expect(pc.changes).toHaveLength(1);
  });

  it('a cancel while it waits to ask again ends at once', async () => {
    const { pc, changes } = setup({ changeRetryMs: [60_000] });
    pc.changeAnswers.push(fails(tooLate()));
    const end = changes.run({ kind: 'recycle', folder: DOCS, names: ['a'] });
    await vi.waitFor(() => expect(changes.working()?.waiting).toBe('pc'));
    changes.cancel();
    expect(await end).toEqual({ kind: 'cancelled' });
    expect(pc.changes).toHaveLength(1);
  });

  it('a cancel that did not get there is told, and the change is followed to its end', async () => {
    const { pc, changes } = setup({ changeNames: 1 });
    const answer = held();
    pc.changeAnswers.push(() => answer.promise);
    pc.cancelAnswers.push(fails(noAnswer()));
    const end = changes.run({ kind: 'copy', folder: DOCS, names: ['a', 'b'], to: PHOTOS });
    await vi.waitFor(() => expect(pc.changes).toHaveLength(1));
    changes.cancel();
    await vi.waitFor(() => expect(changes.working()?.cancelFailed).toBe(true));
    expect(changes.working()?.cancelling).toBe(false);
    answer.resolve();
    // The person wanted it to stop: what is left does not go.
    expect(await end).toEqual({ kind: 'cancelled' });
    expect(pc.changes).toHaveLength(1);
  });

  it('`changed` with no cancel is an error as any other', async () => {
    const { pc, changes } = setup();
    pc.changeAnswers.push(fails(refusedBy('changed')));
    const end = await changes.run({ kind: 'recycle', folder: DOCS, names: ['a'] });
    expect(end).toMatchObject({ kind: 'refused', trouble: { reason: 'changed' } });
  });

  it('another PC or account: the change is cancelled on the one it was for, and says nothing', async () => {
    const { pc, changes } = setup({ changeNames: 1 });
    const answer = held();
    pc.changeAnswers.push(() => answer.promise);
    const end = changes.run({ kind: 'copy', folder: DOCS, names: ['a', 'b'], to: PHOTOS });
    await vi.waitFor(() => expect(pc.changes).toHaveLength(1));
    TestBed.inject(PcChoice).choose({ id: 'pc-2', name: 'Outro' });
    expect(changes.working()).toBeNull();
    answer.resolve();
    expect(await end).toEqual({ kind: 'gone' });
    expect(pc.changes).toHaveLength(1);
    expect(pc.api.cancel.mock.calls[0][1 as never]).toBe('pc-1');
  });
});
