import { LOCALE_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { IDBFactory as FakeIDBFactory, IDBKeyRange as FakeIDBKeyRange } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionState } from '../../core/session/session-state';
import {
  clearPendingShare,
  markInterruptedShare,
  peekPendingShare,
  stashPendingShare,
} from './pending-share-storage';
import { VIDEO_INBOX_DB_FACTORY, VideoInboxDb } from './video-inbox-db';
import { VideoInboxPage } from './video-inbox.page';
import { VideoInboxService } from './video-inbox.service';

describe('VideoInboxPage shared links', () => {
  let fakeIdb: IDBFactory;
  let inboxService: VideoInboxService;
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

    inboxService = TestBed.inject(VideoInboxService);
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

  const saveButton = (el: HTMLElement) =>
    el.querySelector<HTMLButtonElement>('[data-action="save-share"]');

  /** Answers the question about the shared link and waits for the list that follows. */
  async function saveShare({ harness, el }: { harness: RouterTestingHarness; el: HTMLElement }) {
    saveButton(el)!.click();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(saveButton(el)).toBeNull();
      expect(el.querySelector('.loading-state')).toBeNull();
    });
  }

  afterEach(() => {
    session.clear();
    clearPendingShare();
    vi.restoreAllMocks();
  });

  it('asks before saving a link shared by another app', async () => {
    const share = stashPendingShare({ url: 'https://youtu.be/dQw4w9WgXcQ?si=abc' })!;

    const { harness, el } = await open(`/videos?share=${share}`);

    expect(await inboxService.list()).toEqual([]);
    expect(el.querySelector('.share-link')?.textContent?.trim()).toBe(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    );
    expect(el.querySelector('.notice')).toBeNull();

    await saveShare({ harness, el });
    expect(el.querySelector('.notice')?.textContent?.trim()).toBe('Link salvo com sucesso!');
    expect(el.querySelectorAll('.item-card')).toHaveLength(1);
    expect(peekPendingShare(share)).toBeNull();
    expect((await inboxService.list()).map((item) => item.captured_via)).toEqual(['share_target']);
  });

  it('drops a shared link on "Cancelar"', async () => {
    const share = stashPendingShare({ url: 'https://youtu.be/abc' })!;
    const { harness, el } = await open(`/videos?share=${share}`);

    el.querySelector<HTMLButtonElement>('[data-action="cancel-share"]')!.click();
    harness.detectChanges();

    expect(saveButton(el)).toBeNull();
    expect(peekPendingShare(share)).toBeNull();
    expect(await inboxService.list()).toEqual([]);
    await harness.navigateByUrl('/');
    await harness.navigateByUrl('/videos');
    harness.detectChanges();
    expect(saveButton(el)).toBeNull();
  });

  it('asks again on the next visit about a shared link left without an answer', async () => {
    const share = stashPendingShare({ url: 'https://youtu.be/abc' })!;
    const { harness, el } = await open(`/videos?share=${share}`);
    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/videos'));

    await harness.navigateByUrl('/');
    await harness.navigateByUrl('/videos');
    harness.detectChanges();

    expect(saveButton(el)).not.toBeNull();
    expect(await inboxService.list()).toEqual([]);
  });

  it('keeps a link received in the address there until the answer', async () => {
    const url = '/videos?url=https:%2F%2Fyoutu.be%2Fabc';
    const { harness, el } = await open(url);
    expect(TestBed.inject(Router).url).toContain('youtu.be');

    await saveShare({ harness, el });
    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/videos'));
  });

  it('does not ask another account about the shared link', async () => {
    const share = stashPendingShare({ url: 'https://youtu.be/abc' })!;
    const { harness, el } = await open(`/videos?share=${share}`);
    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/videos'));

    session.setUser({ ...user, id: 'next-account' });
    harness.detectChanges();
    expect(saveButton(el)).toBeNull();
    await harness.navigateByUrl('/');
    await harness.navigateByUrl('/videos');
    harness.detectChanges();
    expect(saveButton(el)).toBeNull();
  });

  it('keeps the question open when the shared link cannot be saved', async () => {
    const share = stashPendingShare({ url: 'https://youtu.be/abc' })!;
    const { harness, el } = await open(`/videos?share=${share}`);
    vi.spyOn(inboxService, 'add').mockRejectedValueOnce(new Error('disk full'));

    saveButton(el)!.click();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelector('.notice')?.textContent).toContain('Não foi possível salvar o link');
      expect(saveButton(el)?.disabled).toBe(false);
    });

    await saveShare({ harness, el });
    expect(await inboxService.list()).toHaveLength(1);
  });

  it('saves the link on the screen when its record expired before the answer', async () => {
    const share = stashPendingShare({ url: 'https://youtu.be/abc' })!;
    const { harness, el } = await open(`/videos?share=${share}`);
    clearPendingShare(share);

    await saveShare({ harness, el });
    expect(await inboxService.list()).toHaveLength(1);
  });

  it('saves the pending share named by the route', async () => {
    const share = stashPendingShare({
      url: 'https://www.instagram.com/reel/C3abc123/',
      text: 'Reel pendente',
    })!;

    const { harness, el } = await open(`/videos?share=${share}`);
    await saveShare({ harness, el });
    expect(el.querySelector('.notice')?.textContent?.trim()).toBe('Link salvo com sucesso!');

    const items = await inboxService.list();
    expect(items).toHaveLength(1);
    expect(items[0].canonical_url).toBe('https://www.instagram.com/reel/C3abc123/');
  });

  it('leaves a pending share of another intent untouched', async () => {
    const share = stashPendingShare({ url: 'https://youtu.be/other-intent' })!;

    const { el } = await open('/videos?share=different-intent');
    expect(el.querySelector('.notice')).toBeNull();
    expect(await inboxService.list()).toEqual([]);
    expect(peekPendingShare(share)?.url).toBe('https://youtu.be/other-intent');
  });

  it.each(['url', 'text', 'title'])(
    'keeps the interrupted share pending when /videos receives %s',
    async (field) => {
      const interruptedUrl = 'https://example.org/interrupted';
      const incomingUrl = 'https://example.org/incoming';
      const share = stashPendingShare({ url: interruptedUrl })!;
      markInterruptedShare(share, user.id);

      const { harness, el } = await open(`/videos?${field}=${encodeURIComponent(incomingUrl)}`);
      await saveShare({ harness, el });

      expect((await inboxService.list()).map((item) => item.canonical_url)).toEqual([incomingUrl]);
      expect(peekPendingShare(share)?.url).toBe(interruptedUrl);

      await harness.navigateByUrl('/');
      await harness.navigateByUrl('/videos');
      harness.detectChanges();
      await saveShare({ harness, el });
      expect(el.querySelector(`.btn-open[href="${interruptedUrl}"]`)).not.toBeNull();
      expect(peekPendingShare(share)).toBeNull();
    },
  );

  it('asks about query parameters passed directly to /videos', async () => {
    const { harness, el } = await open(
      '/videos?url=https%3A%2F%2Fvm.tiktok.com%2FZM8abc%2F&text=TikTok',
    );
    expect(await inboxService.list()).toEqual([]);
    await saveShare({ harness, el });

    expect(el.querySelector('.notice')?.textContent?.trim()).toBe('Link salvo com sucesso!');
    const items = await inboxService.list();
    expect(items).toHaveLength(1);
    expect(items[0].platform).toBe('tiktok');
  });

  it('says no valid link was found when the parameters of /videos have none', async () => {
    const { el } = await open('/videos?text=Lista%20de%20compras');

    expect(el.querySelector('.notice')?.textContent?.trim()).toBe(
      'Nenhum link válido encontrado no texto informado.',
    );
    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/videos'));
    expect(await inboxService.list()).toEqual([]);
  });

  it('tells when a shared link was discarded before', async () => {
    await inboxService.captureShare({ url: 'https://youtu.be/a' }, 'manual', 'a');
    await inboxService.updateTriage('a', () => ({ triage: 'trash' }));
    const share = stashPendingShare({ url: 'https://youtu.be/a' })!;
    const { harness, el } = await open(`/videos?share=${share}`);
    await saveShare({ harness, el });
    expect(el.querySelector('.notice')?.textContent).toContain('descartado');
  });
});
