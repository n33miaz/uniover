import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { OfflineQueue } from '../../../core/offline-queue/offline-queue';
import { CalendarEntryRepository } from '../data/calendar/calendar-entry-repository';
import { SessionRepository } from '../data/sessions/session-repository';
import { eventually } from '../shell/screen-test-kit';
import { LiveStore, type RecordLine, type SummaryData } from './live-store';
import { SessionSummary } from './session-summary';
import { TodayStore } from './today-store';

interface Options {
  readonly durationMs?: number | null;
  readonly volumeKg?: number;
  readonly records?: readonly RecordLine[];
  readonly awaitingSets?: number;
  readonly pending?: number;
  readonly showSets?: boolean;
  readonly note?: string;
  readonly missing?: boolean;
}

const record = (over: Partial<RecordLine>): RecordLine =>
  ({
    exerciseName: 'Supino',
    kind: 'maxWeight',
    valueKg: 42.5,
    previousKg: 40,
    reps: 8,
    ...over,
  }) as RecordLine;

async function open(options: Options = {}) {
  const data = {
    session: { startedAt: Date.UTC(2026, 9, 20, 15) },
    routineName: null,
    summary: {
      durationMs: options.durationMs === undefined ? null : options.durationMs,
      volumeKg: options.volumeKg ?? 0,
      workingSets: 0,
    },
    records: options.records ?? [],
    sets: [],
    exercises: new Map(),
  } as unknown as SummaryData;

  TestBed.configureTestingModule({
    providers: [
      {
        provide: LiveStore,
        useValue: { loadSummary: async () => (options.missing ? null : data) },
      },
      { provide: TodayStore, useValue: { awaitingSetsOf: () => options.awaitingSets ?? 0 } },
      { provide: SessionRepository, useValue: { revision: signal(0) } },
      {
        provide: CalendarEntryRepository,
        useValue: {
          revision: signal(0),
          get: async () => (options.note === undefined ? undefined : { note: options.note }),
        },
      },
      { provide: OfflineQueue, useValue: { pendingCount: signal(options.pending ?? 0) } },
    ],
  });
  const fixture = TestBed.createComponent(SessionSummary);
  fixture.componentRef.setInput('sessionId', 's1');
  fixture.componentRef.setInput('showSets', options.showSets ?? false);
  const el = fixture.nativeElement as HTMLElement;
  await eventually(fixture, () => expect(el.querySelector('h1')).not.toBeNull());
  return { fixture, el };
}

const textOf = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, ' ').trim();

/** Os quatro números, na ordem da tela: volume, duração, séries e recordes. */
const stats = (el: HTMLElement) => Array.from(el.querySelectorAll('.stat dd'), textOf);

describe('SessionSummary', () => {
  it('shows zeros, a dash for the unknown duration and no records section for an empty workout', async () => {
    const { el } = await open();

    expect(stats(el)).toEqual(['0 kg', '—', '0', '0']);
    expect(textOf(el.querySelector('.hero .sub'))).toBe('Treino Livre');
    expect(el.querySelector('.records')).toBeNull();
    expect(el.querySelector('.day-note')).toBeNull();
    expect(el.querySelector('.sets')).toBeNull();
    expect(textOf(el.querySelector('.saved'))).toBe('Salvo no aparelho · tudo sincronizado');
  });

  it('says so when the workout has no set and the list is open', async () => {
    const { el } = await open({ showSets: true });

    expect(textOf(el.querySelector('.sets .none'))).toBe('Nenhuma série neste treino.');
  });

  it('shows the note of the day', async () => {
    const { fixture, el } = await open({ note: 'Dormi pouco' });

    await eventually(fixture, () =>
      expect(textOf(el.querySelector('.day-note'))).toBe('Nota do Dia Dormi pouco'),
    );
  });

  it('shows the missing notice when there is no finished workout', async () => {
    const { el } = await open({ missing: true });

    expect(textOf(el.querySelector('h1'))).toBe('Treino Não Encontrado');
  });

  it.each([
    [{ awaitingSets: 1 }, '1 série aguarda envio'],
    [{ awaitingSets: 2 }, '2 séries aguardam envio'],
    [{ pending: 1 }, 'o treino aguarda envio'],
  ])('tells what still waits to be sent: %o', async (options, text) => {
    const { el } = await open(options);

    expect(textOf(el.querySelector('.saved'))).toBe(`Salvo no aparelho · ${text}`);
  });

  it.each([
    [-60_000, '0 min'],
    [29_999, '0 min'],
    [30_000, '1 min'],
    [89_999, '1 min'],
    [90_000, '2 min'],
  ])('rounds a duration of %i ms to %s', async (durationMs, text) => {
    const { el } = await open({ durationMs });

    expect(stats(el)[1]).toBe(text);
  });

  it('writes the volume with at most two decimals', async () => {
    const { el } = await open({ volumeKg: 1234.567 });

    expect(stats(el)[0]).toBe('1.234,57 kg');
  });

  it('lists one record, keeping the lifted load exact and rounding the previous one', async () => {
    const { el } = await open({ records: [record({ valueKg: 42.25, previousKg: 40.04 })] });

    expect(stats(el)[3]).toBe('1');
    expect(Array.from(el.querySelectorAll('.records .ui-row-sub'), textOf)).toEqual([
      'carga máxima 42,25 kg × 8 · antes 40 kg',
    ]);
  });

  it('lists several records, rounding the estimated 1RM and naming a removed exercise', async () => {
    const { el } = await open({
      records: [
        record({}),
        record({ exerciseName: '', kind: 'oneRepMax', valueKg: 51.666, previousKg: 49.95 }),
      ],
    });

    expect(stats(el)[3]).toBe('2');
    expect(Array.from(el.querySelectorAll('.records .ui-row-title'), textOf)).toEqual([
      'Supino',
      'Exercício removido',
    ]);
    expect(textOf(el.querySelectorAll('.records .ui-row-sub')[1])).toBe(
      '1RM estimado 51,7 kg · antes 50 kg',
    );
  });
});
