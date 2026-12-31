import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  clearPendingShare,
  INTERRUPTED_SHARE_STORAGE_KEY,
  interruptedShareId,
  markInterruptedShare,
  peekPendingShare,
  SHARE_WITHOUT_LINK,
  stashPendingShare,
} from './pending-share-storage';
import type { RawSharePayload, TriagedVideoInboxItem } from './video-inbox.model';
import { VideoInboxService } from './video-inbox.service';
import { VideoInboxShare } from './video-inbox-share';

describe('VideoInboxShare', () => {
  let share: VideoInboxShare;
  let query: Record<string, string>;
  let activeAccount: string | null;
  let page: {
    activeAccountId: () => string | null;
    showError: Mock<(text: string) => void>;
    showFeedback: Mock<(text: string) => void>;
    loadItems: Mock<() => Promise<void>>;
  };
  let service: {
    sharedLink: ReturnType<typeof vi.fn>;
    processPendingShare: ReturnType<typeof vi.fn>;
    captureShare: ReturnType<typeof vi.fn>;
  };
  let navigate: ReturnType<typeof vi.fn>;

  const item = { id: 'saved-item', triage: 'keep' } as TriagedVideoInboxItem;
  const url = 'https://www.youtube.com/watch?v=abc123';

  function setQuery(params: Record<string, string> = {}): void {
    query = params;
  }

  function createShare(): void {
    const route = {
      get snapshot() {
        return { queryParamMap: convertToParamMap(query) };
      },
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: ActivatedRoute, useValue: route },
        { provide: Router, useValue: { navigate } },
        { provide: VideoInboxService, useValue: service },
      ],
    });
    share = TestBed.runInInjectionContext(() => new VideoInboxShare(page));
  }

  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    clearPendingShare();
    setQuery();
    activeAccount = 'account-a';
    page = {
      activeAccountId: () => activeAccount,
      showError: vi.fn<(text: string) => void>(),
      showFeedback: vi.fn<(text: string) => void>(),
      loadItems: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    };
    service = {
      sharedLink: vi.fn((payload: RawSharePayload) =>
        payload.url?.includes('youtube.com')
          ? { canonical_url: payload.url, platform: 'youtube' }
          : null,
      ),
      processPendingShare: vi.fn().mockResolvedValue(item),
      captureShare: vi.fn().mockResolvedValue(item),
    };
    navigate = vi.fn().mockResolvedValue(true);
    createShare();
  });

  afterEach(() => {
    clearPendingShare();
    sessionStorage.clear();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  describe('receive', () => {
    it('resumes an interrupted share for the account on an empty query', () => {
      const id = stashPendingShare({ url })!;
      markInterruptedShare(id, 'account-a');

      share.receive('account-a');

      expect(share.sharedLink()).toMatchObject({ id, url });
      expect(interruptedShareId('account-a')).toBe(id);
      expect(navigate).not.toHaveBeenCalled();
    });

    it('clears a stale interrupted mark when its pending record is missing', () => {
      sessionStorage.setItem(
        INTERRUPTED_SHARE_STORAGE_KEY,
        JSON.stringify({ id: 'missing-record', accountId: 'account-a' }),
      );

      share.receive('account-a');

      expect(interruptedShareId('account-a')).toBeNull();
      expect(share.sharedLink()).toBeNull();
    });

    it('shows a direct URL without clearing its query until the link is closed', () => {
      setQuery({ url, title: 'A video' });

      share.receive('account-a');

      expect(share.sharedLink()).toMatchObject({ id: null, url, payload: { title: 'A video' } });
      expect(navigate).not.toHaveBeenCalled();

      share.close(share.sharedLink()!);
      expect(navigate).toHaveBeenCalledWith([], {
        relativeTo: expect.anything(),
        queryParams: {},
        replaceUrl: true,
      });
    });

    it('shows an error and clears the query for an invalid URL', () => {
      setQuery({ url: 'https://example.org/not-a-video' });

      share.receive('account-a');

      expect(share.sharedLink()).toBeNull();
      expect(page.showError).toHaveBeenCalledWith(expect.stringContaining('Nenhum link válido'));
      expect(navigate).toHaveBeenCalledOnce();
    });

    it('loads a pending record, marks it interrupted, and clears the query', () => {
      const id = stashPendingShare({ url })!;
      setQuery({ share: id });

      share.receive('account-a');

      expect(share.sharedLink()).toMatchObject({ id, url });
      expect(interruptedShareId('account-a')).toBe(id);
      expect(navigate).toHaveBeenCalledOnce();
    });

    it('shows an error for SHARE_WITHOUT_LINK and clears the query', () => {
      setQuery({ share: SHARE_WITHOUT_LINK });

      share.receive('account-a');

      expect(page.showError).toHaveBeenCalledWith(expect.stringContaining('Nenhum link válido'));
      expect(navigate).toHaveBeenCalledOnce();
    });
  });

  describe('confirm', () => {
    function receiveDirectLink(): void {
      setQuery({ url });
      share.receive('account-a');
    }

    it.each(['no account', 'no shared link', 'already saving'])(
      'does nothing with %s',
      async (state) => {
        receiveDirectLink();
        if (state === 'no account') activeAccount = null;
        if (state === 'no shared link') share.sharedLink.set(null);
        if (state === 'already saving') share.savingShare.set(true);

        await share.confirm();

        expect(service.captureShare).not.toHaveBeenCalled();
        expect(service.processPendingShare).not.toHaveBeenCalled();
      },
    );

    it('processes a pending id and reports success before reloading', async () => {
      const id = stashPendingShare({ url })!;
      setQuery({ share: id });
      share.receive('account-a');

      await share.confirm();

      expect(service.processPendingShare).toHaveBeenCalledWith(id);
      expect(service.captureShare).not.toHaveBeenCalled();
      expect(page.showFeedback).toHaveBeenCalledWith(expect.stringContaining('Link salvo'));
      expect(page.loadItems).toHaveBeenCalledOnce();
    });

    it('captures the displayed payload when a pending record expired', async () => {
      const id = stashPendingShare({ url })!;
      setQuery({ share: id });
      share.receive('account-a');
      const displayed = share.sharedLink()!.payload;
      service.processPendingShare.mockResolvedValue(null);

      await share.confirm();

      expect(displayed).toMatchObject({ url, text: null, title: null });
      expect(service.captureShare).toHaveBeenCalledWith(displayed);
      expect(page.showFeedback).toHaveBeenCalledOnce();
      expect(page.loadItems).toHaveBeenCalledOnce();
    });

    it('shows an error when capture returns null and reloads', async () => {
      receiveDirectLink();
      service.captureShare.mockResolvedValue(null);

      await share.confirm();

      expect(page.showError).toHaveBeenCalledWith(expect.stringContaining('Nenhum link válido'));
      expect(page.loadItems).toHaveBeenCalledOnce();
    });

    it('shows an error when capture rejects', async () => {
      receiveDirectLink();
      service.captureShare.mockRejectedValue(new Error('save failed'));

      await share.confirm();

      expect(page.showError).toHaveBeenCalledWith(
        expect.stringContaining('Não foi possível salvar'),
      );
      expect(page.loadItems).not.toHaveBeenCalled();
      expect(share.savingShare()).toBe(false);
    });

    it('ignores completion after the active account changes', async () => {
      receiveDirectLink();
      let finishCapture!: (value: TriagedVideoInboxItem) => void;
      service.captureShare.mockImplementation(
        () => new Promise<TriagedVideoInboxItem>((resolve) => (finishCapture = resolve)),
      );

      const pending = share.confirm();
      activeAccount = 'account-b';
      finishCapture(item);
      await pending;

      expect(page.showFeedback).not.toHaveBeenCalled();
      expect(page.showError).not.toHaveBeenCalled();
      expect(page.loadItems).not.toHaveBeenCalled();
      expect(share.sharedLink()).not.toBeNull();
    });
  });

  describe('close', () => {
    it('clears the shared link and pending storage when it has an id', () => {
      const id = stashPendingShare({ url })!;
      const pending = peekPendingShare(id)!;
      share.sharedLink.set({ id, payload: pending, url });

      share.close(share.sharedLink()!);

      expect(share.sharedLink()).toBeNull();
      expect(peekPendingShare(id)).toBeNull();
    });

    it('clears the shared link and query params when id is null', () => {
      setQuery({ url });
      share.receive('account-a');

      share.close(share.sharedLink()!);

      expect(share.sharedLink()).toBeNull();
      expect(navigate).toHaveBeenCalledOnce();
    });
  });
});
