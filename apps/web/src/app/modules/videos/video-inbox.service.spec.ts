import { signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { IDBFactory as FakeIDBFactory, IDBKeyRange as FakeIDBKeyRange } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SessionState } from '../../core/session/session-state';
import {
  clearPendingShare,
  PENDING_SHARE_STORAGE_KEY,
  stashPendingShare,
} from './pending-share-storage';
import { VIDEO_INBOX_DB_FACTORY, VideoInboxDb } from './video-inbox-db';
import type { VideoInboxItem } from './video-inbox.model';
import { VideoInboxService } from './video-inbox.service';
import { formatTriageText } from './video-triage';

describe('VideoInboxService', () => {
  let service: VideoInboxService;
  let fakeSession: { accountId: WritableSignal<string | null> };
  let opened: VideoInboxDb[];

  beforeEach(() => {
    const fakeIdb = new FakeIDBFactory();
    fakeSession = { accountId: signal<string | null>('test-account-1') };
    opened = [];

    TestBed.configureTestingModule({
      providers: [
        VideoInboxService,
        { provide: SessionState, useValue: fakeSession },
        {
          provide: VIDEO_INBOX_DB_FACTORY,
          useValue: (accountId: string) => {
            const db = new VideoInboxDb(`test-inbox-${accountId}`, {
              indexedDB: fakeIdb,
              IDBKeyRange: FakeIDBKeyRange,
            });
            opened.push(db);
            return db;
          },
        },
      ],
    });

    service = TestBed.inject(VideoInboxService);
    clearPendingShare();
  });

  afterEach(() => {
    clearPendingShare();
  });

  it('lists items ordered by captured_at descending', async () => {
    const item1: VideoInboxItem = {
      id: 'item-1',
      canonical_url: 'https://www.youtube.com/watch?v=1',
      platform: 'youtube',
      captured_at: '2026-11-20T10:00:00.000Z',
      raw_text: 'Link 1',
      captured_via: 'share_target',
      status: 'link_only',
    };
    const item2: VideoInboxItem = {
      id: 'item-2',
      canonical_url: 'https://www.youtube.com/watch?v=2',
      platform: 'youtube',
      captured_at: '2026-11-21T10:00:00.000Z',
      raw_text: 'Link 2',
      captured_via: 'share_target',
      status: 'link_only',
    };

    await service.add(item1);
    await service.add(item2);

    const list = await service.list();
    expect(list).toHaveLength(2);
    expect(list[0].id).toBe('item-2');
    expect(list[1].id).toBe('item-1');
  });

  it('deletes an item by id', async () => {
    const item: VideoInboxItem = {
      id: 'item-to-delete',
      canonical_url: 'https://www.instagram.com/reel/456/',
      platform: 'instagram',
      captured_at: new Date().toISOString(),
      raw_text: 'Reel',
      captured_via: 'share_target',
      status: 'link_only',
    };
    await service.add(item);
    await service.delete(item.id);
    expect(await service.list()).toHaveLength(0);
  });

  it('keeps discarded items through a capture retry', async () => {
    const item: VideoInboxItem = {
      id: 'item-to-delete',
      canonical_url: 'https://www.instagram.com/reel/123/',
      platform: 'instagram',
      captured_at: new Date().toISOString(),
      raw_text: 'Reel',
      captured_via: 'share_target',
      status: 'link_only',
    };

    await service.add(item);
    expect(await service.list()).toHaveLength(1);

    await service.updateTriage(item.id, () => ({ triage: 'trash' }));
    await service.captureShare({ url: item.canonical_url }, 'share_target', item.id);
    expect(await service.list()).toMatchObject([{ id: item.id, triage: 'trash' }]);
  });

  it('keeps a discarded link discarded when the same link is captured again', async () => {
    const url = 'https://www.instagram.com/reel/Example/';
    const first = (await service.captureShare({ url }))!;
    await service.updateTriage(first.id, () => ({ triage: 'trash' }));
    await service.captureShare({ url }, 'manual');
    await service.captureShare({ url: `${url}?igsh=abc` });
    expect(await service.list()).toMatchObject([{ id: first.id, triage: 'trash' }]);
  });

  it('rejects invalid clip ranges on every triage write', async () => {
    const item = (await service.captureShare({ url: 'https://www.instagram.com/reel/Example/' }))!;
    for (const clips of [[{ start: 5, end: 2 }], [{ start: Number.NaN, end: 4 }]]) {
      await expect(service.updateTriage(item.id, () => ({ clips }))).rejects.toThrow();
    }
    expect(await service.list()).toMatchObject([{ clips: [] }]);
  });

  it('ignores triage fields passed to add and counts only changed decisions', async () => {
    const base = {
      id: 'cap',
      canonical_url: 'https://www.instagram.com/reel/Example/',
      platform: 'instagram' as const,
      captured_at: '2026-01-01T00:00:00.000Z',
      raw_text: 'x',
      captured_via: 'manual' as const,
      status: 'link_only' as const,
    };
    await service.add({ ...base, triage: 'trash', clips: [{ start: 9, end: 1 }] } as never);
    expect(await service.list()).toMatchObject([{ triage: 'pending', clips: [] }]);
    const text = formatTriageText(await service.list());
    expect(await service.restoreTriage(text)).toEqual({ restored: 0, skipped: 0 });
  });

  it('keeps stored triage when restoring text that matches nothing', async () => {
    const item = (await service.captureShare({ url: 'https://www.instagram.com/reel/Example/' }))!;
    const triage = {
      triage: 'keep' as const,
      use: { video: true, text: true },
      clips: [{ start: 1, end: 5 }],
    };
    await service.updateTriage(item.id, () => triage);
    for (const text of ['LIXO (1): nonexistent', 'SEM DECISÃO (0): -']) {
      expect(await service.restoreTriage(text)).toBeNull();
    }
    expect(await service.list()).toMatchObject([{ id: item.id, ...triage }]);
  });

  it('restores decisions using the source when the saved item ID changes', async () => {
    const original = (await service.captureShare({
      url: 'https://www.instagram.com/reel/Example/',
    }))!;
    const triage = {
      triage: 'keep' as const,
      use: { video: true, text: false },
      clips: [{ start: 1.5, end: 4 }],
    };
    await service.updateTriage(original.id, () => triage);
    const text = formatTriageText(await service.list());

    fakeSession.accountId.set('new-account');
    const replacement = await service.captureShare({ url: 'https://www.instagram.com/p/Example/' });
    const summary = await service.restoreTriage(`${text}\nLIXO (1): unknown`);
    expect(summary).toEqual({ restored: 1, skipped: 1 });
    expect(await service.restoreTriage('hello')).toBeNull();
    expect(await service.list()).toMatchObject([{ ...triage, id: replacement?.id }]);
  });

  it('captures share payload and stores normalized item', async () => {
    const captured = await service.captureShare({
      url: '',
      text: 'Veja esse video incrivel https://youtu.be/dQw4w9WgXcQ?si=abc',
      title: 'Never Gonna Give You Up',
    });

    expect(captured).not.toBeNull();
    expect(captured?.canonical_url).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(captured?.platform).toBe('youtube');
    expect(captured?.captured_via).toBe('share_target');
    expect(captured?.status).toBe('link_only');
    expect(captured?.raw_text).toBe('Veja esse video incrivel https://youtu.be/dQw4w9WgXcQ?si=abc');
    expect(captured?.title).toBe('Never Gonna Give You Up');

    const list = await service.list();
    expect(list).toHaveLength(1);
    expect(list[0].canonical_url).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  });

  it('returns null and does not save when payload has no valid URL', async () => {
    const result = await service.captureShare({
      text: 'Texto qualquer sem nenhum endereco',
    });
    expect(result).toBeNull();
    expect(await service.list()).toHaveLength(0);
  });

  it('keeps a pending share for retry and uses its capture time', async () => {
    const timestamp = Date.now() - 60_000;
    const id = stashPendingShare({ text: '', title: 'https://example.org/video', timestamp })!;
    fakeSession.accountId.set(null);
    await expect(service.processPendingShare(id)).rejects.toThrow();
    fakeSession.accountId.set('test-account-1');
    await Promise.all([service.processPendingShare(id), service.processPendingShare(id)]);
    expect(await service.list()).toMatchObject([
      {
        raw_text: 'https://example.org/video',
        captured_at: new Date(timestamp).toISOString(),
      },
    ]);
    fakeSession.accountId.set('test-account-2');
    expect(await service.list()).toEqual([]);
  });

  it('processes pending share and clears it from storage', async () => {
    const id = stashPendingShare({
      url: 'https://www.instagram.com/reel/C3abc123/?igsh=123',
      text: 'Reel compartilhado enquanto anonimo',
    })!;

    const processed = await service.processPendingShare(id);
    expect(processed).not.toBeNull();
    expect(processed?.canonical_url).toBe('https://www.instagram.com/reel/C3abc123/');
    expect(processed?.platform).toBe('instagram');

    const list = await service.list();
    expect(list).toHaveLength(1);

    const secondCall = await service.processPendingShare(id);
    expect(secondCall).toBeNull();
  });

  it('keeps a share written by another tab while capturing the current share', async () => {
    const id = stashPendingShare({ url: 'https://example.org/first' })!;
    const capturing = service.processPendingShare(id);
    const other = { id: 'other-tab', timestamp: Date.now(), url: 'https://example.org/second' };
    localStorage.setItem(PENDING_SHARE_STORAGE_KEY, JSON.stringify(other));

    expect((await capturing)?.canonical_url).toBe('https://example.org/first');
    expect(await service.processPendingShare(other.id)).toMatchObject({
      id: other.id,
      canonical_url: other.url,
    });
    expect(await service.processPendingShare(other.id)).toBeNull();
  });

  it('only processes the pending share of the requested intent', async () => {
    const id = stashPendingShare({ url: 'https://youtu.be/pending' })!;

    expect(await service.processPendingShare('another-intent')).toBeNull();
    expect(await service.list()).toEqual([]);

    expect(await service.processPendingShare(id)).toMatchObject({ id });
    expect(await service.list()).toHaveLength(1);
  });

  it.each([
    ['without id', { timestamp: 1, url: 'https://youtu.be/legacy' }],
    ['with credentials', { id: 'legacy', timestamp: 1, url: 'https://user:pw@youtu.be/legacy' }],
    ['with an invalid date', { id: 'legacy', timestamp: 'ontem', url: 'https://youtu.be/legacy' }],
  ])('discards a legacy pending record %s instead of saving it', async (_, record) => {
    sessionStorage.setItem(PENDING_SHARE_STORAGE_KEY, JSON.stringify(record));

    expect(await service.processPendingShare('legacy')).toBeNull();
    expect(await service.list()).toEqual([]);
    expect(sessionStorage.getItem(PENDING_SHARE_STORAGE_KEY)).toBeNull();
  });

  it.each(['https://user:password@youtu.be/abc', 'javascript:alert(1)'])(
    'refuses to write %s directly to permanent storage',
    async (canonical_url) => {
      await expect(
        service.add({
          id: 'direct',
          canonical_url,
          platform: 'youtube',
          captured_at: new Date().toISOString(),
          raw_text: canonical_url,
          captured_via: 'manual',
          status: 'link_only',
        }),
      ).rejects.toThrow();
      expect(await service.list()).toEqual([]);
    },
  );

  describe('unsafe protocol rejection in captureShare', () => {
    it.each([
      { url: 'https://user:password@youtu.be/abc' },
      { text: 'Veja https://:password@example.org/video' },
      { url: 'https://example.org/video', title: 'Fonte https://user@example.org/private' },
    ])('rejects credentials before normalizing or storing shared fields', async (payload) => {
      expect(await service.captureShare(payload)).toBeNull();
      expect(await service.list()).toEqual([]);
    });

    it('returns null and does not save when url field has javascript: scheme', async () => {
      const result = await service.captureShare({ url: 'javascript:alert(1)' });
      expect(result).toBeNull();
      expect(await service.list()).toHaveLength(0);
    });

    it('returns null and does not save when url field has data: scheme', async () => {
      const result = await service.captureShare({
        url: 'data:text/html,<script>alert(1)</script>',
      });
      expect(result).toBeNull();
      expect(await service.list()).toHaveLength(0);
    });

    it('returns null and does not save when url field has blob: scheme', async () => {
      const result = await service.captureShare({
        url: 'blob:https://example.com/some-uuid',
      });
      expect(result).toBeNull();
      expect(await service.list()).toHaveLength(0);
    });

    it('returns null and does not save when url field has file: scheme', async () => {
      const result = await service.captureShare({ url: 'file:///etc/passwd' });
      expect(result).toBeNull();
      expect(await service.list()).toHaveLength(0);
    });

    it('returns null and does not save when text field has javascript: scheme', async () => {
      const result = await service.captureShare({ text: 'javascript:alert(document.cookie)' });
      expect(result).toBeNull();
      expect(await service.list()).toHaveLength(0);
    });
  });

  describe('account changes', () => {
    const url = 'https://www.instagram.com/reel/Example/';
    const exported = {
      url,
      captured_at: '2026-01-02T12:00:00.000Z',
      title: null,
      author: null,
    };

    function switchTo(accountId: string | null): void {
      fakeSession.accountId.set(accountId);
      TestBed.tick();
    }

    it('closes the database on sign out and finds the links on the next sign in', async () => {
      const saved = (await service.captureShare({ url }))!;

      switchTo(null);
      expect(opened[0].isOpen()).toBe(false);

      switchTo('test-account-1');
      expect(await service.list()).toMatchObject([{ id: saved.id }]);
    });

    it('closes the database when another account takes over, which sees no links', async () => {
      await service.captureShare({ url });

      switchTo('test-account-2');
      expect(opened[0].isOpen()).toBe(false);
      expect(await service.list()).toEqual([]);
    });

    it('rejects every call without an account and opens no database', async () => {
      await service.list();
      switchTo(null);

      for (const call of [
        () => service.list(),
        () => service.captureShare({ url }),
        () => service.importLinks([exported]),
        () => service.updateTriage('id', () => ({ triage: 'keep' })),
        () => service.restoreTriage('text'),
        () => service.delete('id'),
      ]) {
        await expect(call()).rejects.toThrow('É preciso entrar');
      }
      expect(opened).toHaveLength(1);
      expect(opened[0].isOpen()).toBe(false);
    });

    it.each([
      ['still opening', false],
      ['already open', true],
    ])('settles calls running on a database %s without reopening it', async (_, open) => {
      if (open) await service.list();
      const running = [service.list(), service.importLinks([exported])];

      switchTo('test-account-2');
      for (const result of await Promise.allSettled(running)) {
        if (result.status === 'rejected') expect(result.reason.name).toBe('DatabaseClosedError');
      }
      expect(opened).toHaveLength(1);
      expect(opened[0].isOpen()).toBe(false);
      expect(await service.list()).toEqual([]);
    });
  });

  describe('importLinks', () => {
    const reel = {
      url: 'https://www.instagram.com/reel/AbCdE12345x/?igsh=abc',
      captured_at: '2026-01-02T12:00:00.000Z',
      title: 'Receita de pão inventada',
      author: 'perfil.ficticio',
    };
    const post = {
      url: 'https://www.instagram.com/p/ZyXwV98765q/',
      captured_at: '2026-02-03T13:00:00.000Z',
      title: null,
      author: null,
    };

    it('refuses a link longer than the share parameter limit', async () => {
      const long = {
        ...post,
        url: 'https://example.com/' + 'a'.repeat(5000),
      };
      expect(await service.importLinks([long])).toEqual({ added: 0, existing: 0, invalid: 1 });
      expect(await service.list()).toHaveLength(0);
    });

    it('saves export links with date, caption, author and source key', async () => {
      const summary = await service.importLinks([reel, post]);
      expect(summary).toEqual({ added: 2, existing: 0, invalid: 0 });
      const [latest, oldest] = await service.list();
      expect(latest.canonical_url).toBe('https://www.instagram.com/p/ZyXwV98765q/');
      expect(oldest).toMatchObject({
        canonical_url: 'https://www.instagram.com/reel/AbCdE12345x/',
        platform: 'instagram',
        captured_at: '2026-01-02T12:00:00.000Z',
        captured_via: 'instagram_export',
        status: 'link_only',
        title: 'Receita de pão inventada',
        author: 'perfil.ficticio',
        source_key: 'instagram:AbCdE12345x',
      });
    });

    it('does not duplicate when the same export is imported twice', async () => {
      await service.importLinks([reel, post]);
      const again = await service.importLinks([reel, post]);
      expect(again).toEqual({ added: 0, existing: 2, invalid: 0 });
      expect(await service.list()).toHaveLength(2);
    });

    it('treats /p/ and /reel/ with the same code as one video, keeping the oldest', async () => {
      const summary = await service.importLinks([
        { ...reel, captured_at: '2026-03-01T00:00:00.000Z', title: 'depois' },
        { ...reel, url: 'https://www.instagram.com/p/AbCdE12345x/', title: 'antes' },
      ]);
      expect(summary).toEqual({ added: 1, existing: 1, invalid: 0 });
      expect((await service.list()).map((i) => i.title)).toEqual(['antes']);
    });

    it('fills an empty caption and author from a newer share of the same video', async () => {
      await service.importLinks([
        reel,
        { ...reel, captured_at: '2025-12-01T00:00:00.000Z', title: null, author: null },
      ]);
      const [item] = await service.list();
      expect(item).toMatchObject({
        captured_at: '2025-12-01T00:00:00.000Z',
        title: 'Receita de pão inventada',
        author: 'perfil.ficticio',
      });
    });

    it('skips a link already shared by hand', async () => {
      await service.captureShare({ text: 'olha https://instagram.com/reel/AbCdE12345x' }, 'manual');
      const summary = await service.importLinks([reel]);
      expect(summary).toEqual({ added: 0, existing: 1, invalid: 0 });
      expect(await service.list()).toHaveLength(1);
    });

    it('refuses links that are not http video urls', async () => {
      const summary = await service.importLinks([
        { ...reel, url: 'javascript:alert(1)' },
        { ...reel, url: 'your_instagram_activity/messages/inbox/x/videos/1.mp4' },
        post,
      ]);
      expect(summary).toEqual({ added: 1, existing: 0, invalid: 2 });
    });
  });
});
