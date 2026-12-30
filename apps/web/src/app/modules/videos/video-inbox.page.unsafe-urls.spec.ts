import { LOCALE_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { IDBFactory as FakeIDBFactory, IDBKeyRange as FakeIDBKeyRange } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionState } from '../../core/session/session-state';
import { clearPendingShare } from './pending-share-storage';
import { VIDEO_INBOX_DB_FACTORY, VideoInboxDb } from './video-inbox-db';
import { VideoInboxPage } from './video-inbox.page';
import { VideoInboxService } from './video-inbox.service';

describe('VideoInboxPage', () => {
  let fakeIdb: IDBFactory;
  let session: SessionState;
  const user = {
    id: 'inbox-page-account',
    displayName: 'Teste',
    email: 'teste@example.org',
    role: 'owner',
  };

  beforeEach(() => {
    fakeIdb = new FakeIDBFactory();
    clearPendingShare();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: '', children: [] },
          { path: 'videos', component: VideoInboxPage },
        ]),
        VideoInboxService,
        { provide: LOCALE_ID, useValue: 'en-US' },
        {
          provide: VIDEO_INBOX_DB_FACTORY,
          useValue: (accountId: string) =>
            new VideoInboxDb(`inbox-page-test-${accountId}`, {
              indexedDB: fakeIdb,
              IDBKeyRange: FakeIDBKeyRange,
            }),
        },
      ],
    });

    session = TestBed.inject(SessionState);
    session.setUser(user);
  });

  async function open(
    url = '/videos',
  ): Promise<{ harness: RouterTestingHarness; el: HTMLElement }> {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    const el = harness.fixture.nativeElement as HTMLElement;
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelector('.loading-state')).toBeNull();
    });
    return { harness, el };
  }

  afterEach(() => {
    session.clear();
    clearPendingShare();
    vi.restoreAllMocks();
  });

  describe('unsafe legacy items in the DOM', () => {
    // Registros gravados antes da validação atual: só podem existir direto no IndexedDB.
    async function addItemWithUrl(url: string): Promise<HTMLElement> {
      const preDb = new VideoInboxDb('inbox-page-test-inbox-page-account', {
        indexedDB: fakeIdb,
        IDBKeyRange: FakeIDBKeyRange,
      });
      await preDb.items.put({
        id: 'unsafe-item',
        canonical_url: url,
        platform: 'other',
        captured_at: new Date().toISOString(),
        raw_text: url,
        captured_via: 'share_target',
        status: 'link_only',
      });
      preDb.close();
      const { el } = await open();
      return el;
    }

    it('does not render a link or copy action for a legacy item with credentials', async () => {
      const el = await addItemWithUrl('https://user:password@youtu.be/abc');
      expect(el.querySelector('.item-card a[href]')).toBeNull();
      expect(el.querySelector('.btn-open')).toBeNull();
      expect(el.querySelector('.btn-copy')).toBeNull();
      expect(el.querySelector('.item-url')).not.toBeNull();
      expect(el.querySelector('select[aria-label^="Decisão do item"]')).not.toBeNull();
    });

    it('does not render a clickable anchor for items with javascript: protocol', async () => {
      const el = await addItemWithUrl('javascript:alert(1)');
      const anchor = el.querySelector('.item-card a[href]');
      expect(anchor).toBeNull();
      const span = el.querySelector('.item-url');
      expect(span).not.toBeNull();
      expect(span?.textContent?.trim()).toContain('javascript:alert(1)');
    });

    it('does not render a clickable anchor for items with data: protocol', async () => {
      const el = await addItemWithUrl('data:text/html,<script>alert(1)</script>');
      expect(el.querySelector('.item-card a[href]')).toBeNull();
      expect(el.querySelector('.item-url')).not.toBeNull();
    });

    it('does not render a clickable anchor for items with blob: protocol', async () => {
      const el = await addItemWithUrl('blob:https://example.com/uuid');
      expect(el.querySelector('.item-card a[href]')).toBeNull();
      expect(el.querySelector('.item-url')).not.toBeNull();
    });

    it('does not render a clickable anchor for items with file: protocol', async () => {
      const el = await addItemWithUrl('file:///etc/passwd');
      expect(el.querySelector('.item-card a[href]')).toBeNull();
      expect(el.querySelector('.btn-open')).toBeNull();
      expect(el.querySelector('.item-url')).not.toBeNull();
    });

    it('does not render an open-action anchor for items with javascript: protocol', async () => {
      const el = await addItemWithUrl('javascript:alert(1)');
      const openBtn = el.querySelector('.btn-open');
      expect(openBtn).toBeNull();
    });

    it('renders a normal clickable anchor for items with https: protocol', async () => {
      const el = await addItemWithUrl('https://www.youtube.com/watch?v=abc');
      const anchor = el.querySelector('.item-card a[href]') as HTMLAnchorElement | null;
      expect(anchor).not.toBeNull();
      expect(anchor?.getAttribute('href')).toBe('https://www.youtube.com/watch?v=abc');
      expect(el.querySelector('.item-url')?.textContent).toBe(
        'https://www.youtube.com/watch?v=abc',
      );
    });
  });
});
