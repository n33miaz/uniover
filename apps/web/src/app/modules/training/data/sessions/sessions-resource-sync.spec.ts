import { TestBed } from '@angular/core/testing';
import { TRAINING_RESOURCE_SYNCS } from '../sync/resource-sync';
import { sessionDto, setDto, setupSessions } from './session-data-test-kit';
import { SessionsResourceSync, SetsResourceSync } from './sessions-resource-sync';

function setup() {
  const t = setupSessions();
  const resources = TestBed.inject(TRAINING_RESOURCE_SYNCS);
  return {
    ...t,
    sessions: resources.find((r) => r instanceof SessionsResourceSync)!,
    sets: resources.find((r) => r instanceof SetsResourceSync)!,
  };
}

describe('sessions and sets resource sync', () => {
  it('falls back to the server time when the server sends unreadable timestamps', async () => {
    const t = setup();
    const updatedAt = '2026-10-01T10:00:00Z';

    await t.sessions.merge([sessionDto('s1', { updatedAt, startedAt: 'x', clientUpdatedAt: 'x' })]);
    await t.sets.merge([setDto('t1', 's1', { updatedAt, completedAt: 'x', clientUpdatedAt: 'x' })]);

    const at = Date.parse(updatedAt);
    expect(await t.trainingDb.sessions.get('s1')).toMatchObject({
      startedAt: at,
      clientUpdatedAt: at,
    });
    expect(await t.trainingDb.sets.get('t1')).toMatchObject({
      completedAt: at,
      clientUpdatedAt: at,
    });
  });

  it('rejects the page when the device cannot store it, so the cursor does not move on', async () => {
    const t = setup();
    t.trainingDb.close();

    await expect(t.sessions.merge([sessionDto('s1')])).rejects.toMatchObject({
      name: 'DatabaseClosedError',
    });
    await expect(t.sets.merge([setDto('t1', 's1')])).rejects.toMatchObject({
      name: 'DatabaseClosedError',
    });
  });
});
