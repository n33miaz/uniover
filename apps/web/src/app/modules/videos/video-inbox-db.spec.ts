import Dexie from 'dexie';
import { IDBFactory as FakeIDBFactory, IDBKeyRange as FakeIDBKeyRange } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { VideoInboxDb } from './video-inbox-db';

describe('VideoInboxDb upgrade to version 2', () => {
  it('keeps every version 1 item and fills source_key, duplicates included', async () => {
    const options = { indexedDB: new FakeIDBFactory(), IDBKeyRange: FakeIDBKeyRange };
    const legacy = new Dexie('upgrade-test', options);
    legacy.version(1).stores({ items: 'id, canonical_url, platform, captured_at, status' });
    const base = {
      platform: 'instagram',
      raw_text: '',
      captured_via: 'manual',
      status: 'link_only',
    };
    await legacy.table('items').bulkAdd([
      {
        ...base,
        id: 'a',
        canonical_url: 'https://www.instagram.com/p/AbCdE12345x/',
        captured_at: '1',
      },
      {
        ...base,
        id: 'b',
        canonical_url: 'https://www.instagram.com/reel/AbCdE12345x/',
        captured_at: '2',
      },
      {
        ...base,
        id: 'c',
        canonical_url: 'https://youtu.be/xyz',
        platform: 'youtube',
        captured_at: '3',
      },
    ]);
    legacy.close();

    const db = new VideoInboxDb('upgrade-test', options);
    const items = await db.items.orderBy('captured_at').toArray();
    expect(items.map((i) => [i.id, i.source_key])).toEqual([
      ['a', 'instagram:AbCdE12345x'],
      ['b', 'instagram:AbCdE12345x'],
      ['c', 'https://youtu.be/xyz'],
    ]);
    expect(await db.items.where('source_key').equals('instagram:AbCdE12345x').count()).toBe(2);
    db.close();
  });
});
