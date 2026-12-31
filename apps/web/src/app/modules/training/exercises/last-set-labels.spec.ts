import { TestBed } from '@angular/core/testing';
import type { LastPerformance } from '../data/sessions/session-repository';
import { SessionRepository } from '../data/sessions/session-repository';
import { LastSetLabels } from './last-set-labels';

const exercise = (id: string) => ({ id, recordType: 'reps_only' as const });

const performance = (reps: number) =>
  ({ sets: [{ weightKg: null, reps, durationS: null }] }) as unknown as LastPerformance;

/** Lets every pending microtask run. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve));

function setup() {
  const lookups: {
    id: string;
    resolve: (last: LastPerformance | null) => void;
    reject: (error: Error) => void;
  }[] = [];
  const sessions: Pick<SessionRepository, 'lastPerformance'> = {
    lastPerformance: (id) =>
      new Promise((resolve, reject) => lookups.push({ id, resolve, reject })),
  };
  TestBed.configureTestingModule({
    providers: [LastSetLabels, { provide: SessionRepository, useValue: sessions }],
  });
  const store = TestBed.inject(LastSetLabels);
  const asked = () => lookups.map((lookup) => lookup.id);
  return { store, lookups, asked };
}

describe('LastSetLabels', () => {
  it('asks once for each exercise across separate requests', async () => {
    const { store, lookups, asked } = setup();

    store.request([exercise('ex-a'), exercise('ex-b')]);
    store.request([exercise('ex-b'), exercise('ex-c')]);
    await settle();
    expect(asked()).toEqual(['ex-a']);

    lookups[0].resolve(performance(8));
    await settle();
    store.request([exercise('ex-a')]);
    lookups[1].resolve(performance(9));
    await settle();
    lookups[2].resolve(performance(10));
    await settle();
    store.request([exercise('ex-a'), exercise('ex-b'), exercise('ex-c')]);
    await settle();

    expect(asked()).toEqual(['ex-a', 'ex-b', 'ex-c']);
    expect([...store.labels()]).toEqual([
      ['ex-a', '× 8'],
      ['ex-b', '× 9'],
      ['ex-c', '× 10'],
    ]);
  });

  it('reads an id repeated in one request twice and keeps the later answer', async () => {
    const { store, lookups, asked } = setup();

    store.request([exercise('ex-a'), exercise('ex-a')]);
    await settle();
    lookups[0].resolve(performance(8));
    await settle();
    lookups[1].resolve(performance(9));
    await settle();
    store.request([exercise('ex-a')]);
    await settle();

    expect(asked()).toEqual(['ex-a', 'ex-a']);
    expect([...store.labels()]).toEqual([['ex-a', '× 9']]);
  });

  it('stores null for an exercise without a previous performance', async () => {
    const { store, lookups } = setup();

    store.request([exercise('ex-a')]);
    await settle();
    expect(store.labels().has('ex-a')).toBe(false);

    lookups[0].resolve(null);
    await settle();

    expect(store.labels().get('ex-a')).toBeNull();
  });

  it('stores null for a failed lookup and goes on to the later exercises', async () => {
    const { store, lookups, asked } = setup();

    store.request([exercise('ex-a'), exercise('ex-b')]);
    store.request([exercise('ex-c')]);
    await settle();
    lookups[0].reject(new Error('lookup failed'));
    await settle();
    expect(asked()).toEqual(['ex-a', 'ex-b']);

    lookups[1].resolve(performance(12));
    await settle();
    lookups[2].resolve(performance(6));
    await settle();
    store.request([exercise('ex-a')]);
    await settle();

    expect(asked()).toEqual(['ex-a', 'ex-b', 'ex-c']);
    expect([...store.labels()]).toEqual([
      ['ex-a', null],
      ['ex-b', '× 12'],
      ['ex-c', '× 6'],
    ]);
  });
});
