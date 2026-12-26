/// <reference types="node" />
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { TestBed } from '@angular/core/testing';
import Dexie from 'dexie';
import 'fake-indexeddb/auto';
import { pcPrefsStorageKey } from '../../modules/pc/data/pc-prefs';
import { RESOURCE_NAMES } from '../../modules/training/data/sync/resource-names';
import { ShoppingDb, shoppingDbName } from '../../modules/shopping/shopping-db';
import { TrainingDb, trainingDbName } from '../../modules/training/data/training-db';
import { swapsKey } from '../../modules/training/today/swap-store';
import { programStartDismissedKey } from '../../modules/training/today/today-store';
import { tvPrefsStorageKey } from '../../modules/tv/data/tv-prefs';
import { VideoInboxDb, videoInboxDbName } from '../../modules/videos/video-inbox-db';
import { tourKey } from '../../shared/ui/tour/tour-marks';
import { modulePrefsStorageKey } from '../modules/module-prefs';
import { OfflineDb, offlineDbName } from '../offline-queue/offline-db';
import { installHintKey } from '../pwa/install-hint-memory';
import { LEGACY_OWNER_KEY } from './account-id';
import { themePreferenceStorageKey } from './appearance.service';
import { DB_CLOSE_GRACE_MS } from './db-close';
import { ACCOUNT_DATABASES, DeviceData, ERASE_BY_DEFAULT, ERASE_MARK_KEY } from './device-data';
import { SessionState } from './session-state';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const APP = resolve(process.cwd(), 'src/app');

/** The base name of every database the app names after an account, read from its own source. */
function basesInUse(): string[] {
  const bases = readdirSync(APP, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && !/(\.spec|[\\/]account-id)\.ts$/.test(file))
    .flatMap((file) => {
      const source = readFileSync(join(APP, file), 'utf8');
      return Array.from(source.matchAll(/\baccountDatabaseName\(\s*([^,]+?)\s*,/g), ([, base]) => {
        const literal = /^'([^']+)'$/.exec(base) ?? new RegExp(`${base} = '([^']+)'`).exec(source);
        return literal?.[1] ?? `${file}: ${base}`;
      });
    });
  return [...new Set(bases)].sort();
}

function put(name: string, table = 'rows', rows = 1): Promise<IDBDatabase> {
  return new Promise((done, fail) => {
    const open = indexedDB.open(name, 1);
    open.onupgradeneeded = () => {
      const store = open.result.createObjectStore(table, { autoIncrement: true });
      for (let index = 0; index < rows; index++) store.add({ index });
    };
    open.onsuccess = () => done(open.result);
    open.onerror = () => fail(open.error);
  });
}
const plant = async (name: string, table?: string, rows?: number) =>
  (await put(name, table, rows)).close();
const plantAccount = async (id: string) => {
  for (const name of [offlineDbName, trainingDbName, shoppingDbName, videoInboxDbName])
    await plant(name(id));
};
const names = async () =>
  (await indexedDB.databases())
    .map((db) => db.name ?? '')
    .filter((name) => name.startsWith('uniover-'))
    .sort();
const namesOf = async (id: string) => (await names()).filter((name) => name.includes(id));
const marked = () => JSON.parse(localStorage.getItem(ERASE_MARK_KEY) ?? '[]') as string[];

describe('DeviceData', () => {
  const data = () => TestBed.inject(DeviceData);
  const dexieDefaults = { ...Dexie.dependencies };

  function openPage() {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{ provide: DB_CLOSE_GRACE_MS, useValue: 20 }],
    });
  }

  beforeEach(async () => {
    // Dexie keeps the IndexedDB it found when it loaded, which may have been before the fake one was installed.
    Object.assign(Dexie.dependencies, { indexedDB, IDBKeyRange });
    localStorage.clear();
    for (const name of await names()) {
      await new Promise((done) => {
        const request = indexedDB.deleteDatabase(name);
        request.onsuccess = request.onerror = done;
      });
    }
    openPage();
  });
  afterEach(() => {
    Object.assign(Dexie.dependencies, dexieDefaults);
    TestBed.resetTestingModule();
    localStorage.clear();
  });

  describe('registry', () => {
    it('lists every database the app names after an account', () => {
      expect(basesInUse()).toHaveLength(4);
      expect(ACCOUNT_DATABASES.map((item) => item.base).sort()).toEqual(basesInUse());
    });

    it('counts unsent changes in tables that exist', () => {
      const tables = new Map(
        [
          new OfflineDb('uniover-offline'),
          new TrainingDb('uniover-training'),
          new ShoppingDb('uniover-shopping'),
          new VideoInboxDb('uniover-videos'),
        ].map((db) => [db.name, db.tables.map((table) => table.name)]),
      );
      const counted = ACCOUNT_DATABASES.filter((item) => item.unsentTable !== undefined);
      expect(counted.map((item) => item.base).sort()).toEqual([
        'uniover-offline',
        'uniover-shopping',
      ]);
      for (const item of counted) expect(tables.get(item.base)).toContain(item.unsentTable);
    });

    it('lists every training and video table that has no copy on the server', () => {
      const onlyHere = (base: string) =>
        Object.values(ACCOUNT_DATABASES.find((item) => item.base === base)?.onlyHere ?? {});
      const synced = [...Object.values(RESOURCE_NAMES), 'foods', 'meals'];
      // Bookkeeping, a retired queue, and the images that live and die with their assessment.
      const notCounted = ['meta', 'syncState', 'photoSync', 'assessmentDocuments'];
      expect([...onlyHere('uniover-training'), ...synced, ...notCounted].sort()).toEqual(
        new TrainingDb('uniover-training').tables.map((table) => table.name).sort(),
      );
      expect(onlyHere('uniover-videos')).toEqual(
        new VideoInboxDb('uniover-videos').tables.map((table) => table.name),
      );
    });

    it('erases by default for a guest and keeps for the owner', () => {
      expect(ERASE_BY_DEFAULT).toEqual({ guest: true, owner: false });
    });
  });

  describe('erase', () => {
    it('takes the databases of one account and leaves everything else', async () => {
      await plantAccount(A);
      await plantAccount(B);
      await plant('uniover-training');
      await plant('uniover-offline');
      await plant('uniover-device');

      await data().prepare(A);
      await data().erase(A);

      expect(await names()).toEqual(
        [
          offlineDbName(B),
          trainingDbName(B),
          shoppingDbName(B),
          videoInboxDbName(B),
          'uniover-training',
          'uniover-offline',
          'uniover-device',
        ].sort(),
      );
    });

    it('takes the settings that carry the account id, and keeps the theme and the device ones', async () => {
      const own = (id: string) => [
        swapsKey(id),
        programStartDismissedKey(id, '2026-12-24'),
        modulePrefsStorageKey(id),
        pcPrefsStorageKey(id),
        tvPrefsStorageKey(id),
        tvPrefsStorageKey(id, 'tv-1'),
        installHintKey('tv', id),
        tourKey(id, 'tv'),
      ];
      const kept = [
        ...own(B),
        themePreferenceStorageKey(A),
        'uniover.theme.v1',
        'uniover.sign-out-pending',
        `another-app.${A}`,
      ];
      for (const key of [...own(A), ...kept]) localStorage.setItem(key, 'x');
      localStorage.setItem(LEGACY_OWNER_KEY, A);

      await data().prepare(A);
      await data().erase(A);

      for (const key of own(A)) expect(localStorage.getItem(key), key).toBeNull();
      for (const key of kept) expect(localStorage.getItem(key), key).toBe('x');
      expect(localStorage.getItem(LEGACY_OWNER_KEY)).toBe(A);
    });

    it('erases again after the closing grace what a late write brought back, then drops the mark', async () => {
      await plantAccount(A);
      await data().prepare(A);
      await data().erase(A);
      expect(await namesOf(A)).toEqual([]);
      expect(data().isErasing(A)).toBe(true);

      await plant(trainingDbName(A));
      await vi.waitFor(() => expect(localStorage.getItem(ERASE_MARK_KEY)).toBeNull());
      expect(await namesOf(A)).toEqual([]);
      expect(data().isErasing(A)).toBe(false);
    });
  });

  describe('a database another tab holds open', () => {
    it('stays in the mark, only by name, and goes at the next opening', async () => {
      await plantAccount(A);
      const held = await put(trainingDbName(A));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        await data().prepare(A);
        const done = data().erase(A);
        // The other three go at once; only then does the clock run out on the one that is held.
        await vi.waitFor(async () => expect(await namesOf(A)).toEqual([trainingDbName(A)]));
        await vi.advanceTimersByTimeAsync(3_000);
        await done;
        await vi.advanceTimersByTimeAsync(40);
        await new Promise((next) => setImmediate(next));
        await vi.advanceTimersByTimeAsync(3_000);
        await vi.waitFor(() => expect(marked()).toEqual([trainingDbName(A)]));
      } finally {
        vi.useRealTimers();
        held.close();
      }

      openPage();
      await data().resume();
      expect(await namesOf(A)).toEqual([]);
      expect(localStorage.getItem(ERASE_MARK_KEY)).toBeNull();
    });
  });

  describe('resume', () => {
    it('drops the mark of the account in use: its data is in use again', async () => {
      await plantAccount(A);
      await plantAccount(B);
      await data().prepare(A);
      await data().prepare(B);
      TestBed.inject(SessionState).setUser({ id: A, email: 'a@b.c', displayName: 'A' });

      await data().resume();

      expect(await namesOf(A)).toHaveLength(4);
      expect(await namesOf(B)).toEqual([]);
      expect(localStorage.getItem(ERASE_MARK_KEY)).toBeNull();
    });

    it('removes nothing for a mark under the old key', async () => {
      await plantAccount(A);
      await plantAccount(B);
      const planted = await names();
      localStorage.setItem('uniover.device-data.erase', JSON.stringify(planted));
      TestBed.inject(SessionState).setUser({ id: A, email: 'a@b.c', displayName: 'A' });

      await data().resume();

      expect(planted).toHaveLength(8);
      expect(await names()).toEqual(planted);
    });

    it('ignores anything in the mark that is not a database of an account', async () => {
      await plant('uniover-training');
      await plant('uniover-device');
      await plant(videoInboxDbName(A));
      localStorage.setItem(
        ERASE_MARK_KEY,
        JSON.stringify(['uniover-training', 'uniover-device', 7, null, videoInboxDbName(A)]),
      );
      await data().resume();
      expect(await names()).toEqual(['uniover-device', 'uniover-training']);
    });

    it('does nothing without a mark', async () => {
      await plantAccount(A);
      localStorage.setItem(ERASE_MARK_KEY, 'not json');
      await data().resume();
      expect(await namesOf(A)).toHaveLength(4);
    });
  });

  describe('lossCounts', () => {
    const NOTHING = { photos: 0, assessments: 0, videos: 0, unsent: 0 };
    const fill = async (db: Dexie, rows: Record<string, object[]>) => {
      await db.open();
      for (const [table, items] of Object.entries(rows)) await db.table(table).bulkAdd(items);
      db.close();
    };
    const ids = (count: number) => Array.from({ length: count }, (_, id) => ({ id: `${id}` }));

    it('adds the write queue and the shopping queue of the account', async () => {
      await plant(offlineDbName(A), 'outbox', 2);
      await plant(shoppingDbName(A), 'operations', 3);
      await plant(offlineDbName(B), 'outbox', 5);
      expect(await data().lossCounts(A)).toEqual({ ...NOTHING, unsent: 5 });
    });

    it('counts what exists only on this device, never what another account has', async () => {
      const only = (photos: number, assessments: number) => ({
        photos: ids(photos),
        physicalAssessments: ids(assessments),
        sessions: ids(4),
      });
      await fill(new TrainingDb(trainingDbName(A)), only(3, 1));
      await fill(new VideoInboxDb(videoInboxDbName(A)), { items: ids(2) });
      await fill(new TrainingDb(trainingDbName(B)), only(7, 7));
      await fill(new VideoInboxDb(videoInboxDbName(B)), { items: ids(7) });
      expect(await data().lossCounts(A)).toEqual({
        photos: 3,
        assessments: 1,
        videos: 2,
        unsent: 0,
      });
    });

    it('says nothing to a guest about the saved videos, which that account cannot open', async () => {
      TestBed.inject(SessionState).setUser({
        id: A,
        email: 'a@example.com',
        displayName: 'A',
        role: 'guest',
        permissions: ['module:training'],
      });
      await fill(new TrainingDb(trainingDbName(A)), { photos: ids(1) });
      await fill(new VideoInboxDb(videoInboxDbName(A)), { items: ids(2) });
      expect(await data().lossCounts(A)).toEqual({ ...NOTHING, photos: 1 });
      expect(await namesOf(A)).toContain(videoInboxDbName(A));
    });

    it('leaves out a photo the person has already deleted', async () => {
      await fill(new TrainingDb(trainingDbName(A)), {
        photos: [{ id: 'seen' }, { id: 'deleted', hidden: true }],
      });
      expect(await data().lossCounts(A)).toEqual({ ...NOTHING, photos: 1 });
    });

    it('is zero for a database from before those tables existed', async () => {
      await plant(trainingDbName(A), 'exercises');
      expect(await data().lossCounts(A)).toEqual(NOTHING);
    });

    it('is zero, and creates no database, for an account that never wrote here', async () => {
      expect(await data().lossCounts(A)).toEqual(NOTHING);
      expect(await names()).toEqual([]);
    });

    it('is unknown when a queue cannot be read', async () => {
      await plant(offlineDbName(A), 'something-else');
      expect(await data().lossCounts(A)).toBeNull();
    });

    it.each([trainingDbName, videoInboxDbName])(
      'is unknown when a database with the only copy cannot be opened (%o)',
      async (nameOf) => {
        const open = indexedDB.open.bind(indexedDB);
        const spy = vi.spyOn(indexedDB, 'open').mockImplementation((name, version) => {
          if (name === nameOf(A)) throw new DOMException('unreadable', 'UnknownError');
          return open(name, version);
        });
        try {
          expect(await data().lossCounts(A)).toBeNull();
        } finally {
          spy.mockRestore();
        }
      },
    );
  });
});
