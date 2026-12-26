import { TestBed } from '@angular/core/testing';
import { createTrainingTestDb } from '../../data/sync/training-test-kit';
import { TRAINING_DB, type TrainingDb } from '../../data/training-db';
import { BodyNoticeStore, META_BODY_NOTICE_SEEN } from './notice-store';

describe('BodyNoticeStore', () => {
  type Row = Awaited<ReturnType<TrainingDb['meta']['get']>>;

  /** Só a tabela `meta` do banco local, com a leitura e a gravação que o teste quiser. */
  function open(meta: { get: () => Promise<Row>; put?: () => Promise<unknown> }) {
    const put = vi.fn(meta.put ?? (() => Promise.resolve()));
    const db = { meta: { get: meta.get, put } };
    return { store: create(db), put };
  }

  function create(db: unknown): BodyNoticeStore {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [BodyNoticeStore, { provide: TRAINING_DB, useValue: db }],
    });
    return TestBed.inject(BodyNoticeStore);
  }

  const read = (store: BodyNoticeStore) => vi.waitFor(() => expect(store.seen()).not.toBeNull());
  const broken = () => Promise.reject(new Error('o banco não abre'));

  it('guarda o "Entendi" no aparelho, e a próxima abertura já o lê', async () => {
    const db = createTrainingTestDb();
    try {
      const first = create(db);
      expect(first.seen()).toBeNull();
      await read(first);
      expect(first.seen()).toBe(false);
      await first.acknowledge();
      expect(first.seen()).toBe(true);

      const second = create(db);
      await read(second);
      expect(second.seen()).toBe(true);
    } finally {
      db.close();
    }
  });

  it.each(['true', 1, false, null])('só o valor `true` conta como lido, não %j', async (value) => {
    const { store } = open({ get: async () => ({ key: META_BODY_NOTICE_SEEN, value }) as Row });
    await read(store);
    expect(store.seen()).toBe(false);
  });

  it('com o banco que não abre mostra o aviso, e o "Entendi" vale até fechar a tela', async () => {
    const { store, put } = open({ get: broken, put: broken });
    await read(store);
    expect(store.seen()).toBe(false);
    await expect(store.acknowledge()).resolves.toBeUndefined();
    expect(put).toHaveBeenCalledTimes(1);
    expect(store.seen()).toBe(true);
  });

  it('o "Entendi" vale na hora, mas só termina com a gravação', async () => {
    let saved!: () => void;
    const saving = new Promise<void>((resolve) => (saved = resolve));
    const { store } = open({ get: async () => undefined, put: () => saving });
    const order: string[] = [];
    const acknowledged = store.acknowledge().then(() => order.push('fim'));
    expect(store.seen()).toBe(true);
    await read(store);
    order.push('gravou');
    saved();
    await acknowledged;
    expect(order).toEqual(['gravou', 'fim']);
  });

  it('um "Entendi" durante a leitura não é desfeito por ela', async () => {
    let answer!: (row: Row) => void;
    const reading = new Promise<Row>((resolve) => (answer = resolve));
    const { store } = open({ get: () => reading });
    await store.acknowledge();
    answer(undefined);
    await reading;
    await Promise.resolve();
    await Promise.resolve();
    expect(store.seen()).toBe(true);
  });
});
