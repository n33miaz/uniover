import { LOCALE_ID } from '@angular/core';
import { By } from '@angular/platform-browser';
import { TestBed } from '@angular/core/testing';
import { clearTranslations, loadTranslations } from '@angular/localize';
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
import {
  platformLabel,
  type TriagedVideoInboxItem,
  type VideoInboxItem,
} from './video-inbox.model';
import { VideoInboxPage } from './video-inbox.page';
import { VideoPlayerComponent } from './video-player.component';
import { VideoInboxService } from './video-inbox.service';
import { instagramLinksFixture, POST_B, REEL_A } from './testing/instagram-links.fixture';
import { exportZip } from './testing/instagram-export.fixture';
import { buildZip } from './testing/zip-builder';

describe('VideoInboxPage', () => {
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

  function submitLink(el: HTMLElement, value: string): void {
    const input = el.querySelector<HTMLInputElement>('.add-input')!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    el.querySelector<HTMLFormElement>('.add-form')!.requestSubmit();
  }

  function press(harness: RouterTestingHarness, el: HTMLElement, selector: string): void {
    el.querySelector<HTMLButtonElement>(selector)!.click();
    harness.detectChanges();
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

  it('displays empty state when no links have been saved yet', async () => {
    const { el } = await open();
    expect(el.querySelector('.empty-state')).not.toBeNull();
    expect(el.textContent).toContain('Nenhum Link na Caixa');
  });

  it('says the list could not be read, never that it is empty, and reads it again on request', async () => {
    await inboxService.captureShare({ url: 'https://youtu.be/a' }, 'manual', 'a');
    vi.spyOn(inboxService, 'list').mockRejectedValueOnce(new Error('blocked'));
    const { harness, el } = await open();
    expect(el.querySelector('.empty-state')).toBeNull();
    expect(el.querySelector('.count-badge')).toBeNull();
    const failed = el.querySelector('.load-failed')!;
    expect(failed.getAttribute('role')).toBe('alert');
    failed.querySelector('button')!.click();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelectorAll('.item-card')).toHaveLength(1);
    });
    expect(el.querySelector('.load-failed')).toBeNull();
    expect(el.querySelector('.count-badge')?.textContent?.trim()).toBe('1');
  });

  it('shows on the closed card the uses marked with the keyboard, and once only when it is open', async () => {
    await inboxService.captureShare({ url: 'https://youtu.be/a' }, 'manual', 'a');
    await inboxService.updateTriage('a', () => ({ clips: [{ start: 2, end: 8 }] }));
    const { harness, el } = await open();
    expect(el.querySelector('.clips-tag')?.textContent).toContain('1');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'v' }));
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelector('.use-tag')?.textContent).toBe('Vídeo');
    });
    press(harness, el, '.btn-more');
    expect(el.querySelector('.use-tag, .clips-tag')).toBeNull();
    expect(el.querySelectorAll('.btn-action[aria-pressed="true"]')).toHaveLength(1);
  });

  it('tells how many filters are on while their menus are closed', async () => {
    await inboxService.captureShare({ url: 'https://youtu.be/a' }, 'manual', 'a');
    const { harness, el } = await open();
    expect(el.querySelector('select[aria-label^="Filtrar"]')).toBeNull();
    press(harness, el, '.btn-filters');
    expect(el.querySelector('.btn-filters .ui-chip')).toBeNull();
    const platform = el.querySelector<HTMLSelectElement>('[aria-label="Filtrar por plataforma"]')!;
    platform.value = 'tiktok';
    platform.dispatchEvent(new Event('change'));
    harness.detectChanges();
    press(harness, el, '.btn-filters');
    expect(el.querySelector('.btn-filters .ui-chip')?.textContent?.trim()).toBe('1');
    press(harness, el, '.clear-filters');
    expect(el.querySelector('.btn-filters .ui-chip')).toBeNull();
  });

  it('keeps the links on the screen while the list is read again', async () => {
    await inboxService.captureShare({ url: 'https://youtu.be/a' }, 'manual', 'a');
    const { harness, el } = await open();
    const list = vi.spyOn(inboxService, 'list').mockReturnValue(new Promise(() => undefined));
    const input = el.querySelector<HTMLInputElement>('.add-form input')!;
    input.value = 'https://youtu.be/b';
    input.dispatchEvent(new Event('input'));
    el.querySelector<HTMLFormElement>('.add-form')!.requestSubmit();
    await vi.waitFor(() => expect(list).toHaveBeenCalled());
    harness.detectChanges();
    expect(el.querySelector('.loading-state')).toBeNull();
    expect(el.querySelectorAll('.item-card')).toHaveLength(1);
  });

  it('offers to clear the filters when none of the links match', async () => {
    await inboxService.captureShare({ url: 'https://youtu.be/a' }, 'manual', 'a');
    const { harness, el } = await open();
    const search = el.querySelector<HTMLInputElement>('input[type="search"]')!;
    search.value = 'nothing like this';
    search.dispatchEvent(new Event('input'));
    harness.detectChanges();
    expect(el.querySelector('.item-card')).toBeNull();
    el.querySelector<HTMLButtonElement>('.clear-filters')!.click();
    harness.detectChanges();
    expect(el.querySelectorAll('.item-card')).toHaveLength(1);
    expect(search.value).toBe('');
  });

  it('has one link to open each video and one main action while it asks about a shared link', async () => {
    await inboxService.captureShare({ url: 'https://youtu.be/a' }, 'manual', 'a');
    const { el } = await open('/videos?url=https://youtu.be/b');
    expect(el.querySelectorAll('.item-card a[href]')).toHaveLength(1);
    const main = [...el.querySelectorAll('.primary')].map((button) => button.textContent?.trim());
    expect(main).toEqual(['Salvar Link']);
  });

  it('renders saved links with platform chip, canonical url and metadata', async () => {
    const fakeItem: VideoInboxItem = {
      id: 'test-1',
      canonical_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      platform: 'youtube',
      captured_at: '2026-11-23T14:30:00.000Z',
      raw_text: 'Assista no YouTube https://youtu.be/dQw4w9WgXcQ',
      captured_via: 'share_target',
      status: 'link_only',
      title: 'Rick Astley',
    };

    const preDb = new VideoInboxDb('inbox-page-test-inbox-page-account', {
      indexedDB: fakeIdb,
      IDBKeyRange: FakeIDBKeyRange,
    });
    await preDb.items.put(fakeItem);

    const { harness, el } = await open();

    const items = el.querySelectorAll('.item-card');
    expect(items).toHaveLength(1);
    expect(el.querySelector('.platform-chip')?.textContent?.trim()).toBe('YouTube');
    expect(el.querySelector('.item-title')?.textContent?.trim()).toBe('Rick Astley');
    expect(el.querySelector('.btn-open')?.getAttribute('href')).toBe(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    );
    press(harness, el, '.btn-more');
    expect(el.querySelector('.status-tag')?.textContent?.trim()).toBe('Apenas link');
    expect(el.querySelector('.via-tag')?.textContent?.trim()).toBe('Compartilhamento');
    const captured = new Date(fakeItem.captured_at);
    const date = captured.toLocaleDateString('en-US', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
    const time = captured.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
    expect(el.querySelector('.item-date')?.textContent?.trim()).toBe(`${date} ${time}`);
  });

  it('clears the previous account links and feedback on silent token replacement', async () => {
    const share = stashPendingShare({ url: 'https://youtu.be/previous' })!;
    const { harness, el } = await open(`/videos?share=${share}`);
    await saveShare({ harness, el });
    expect(el.querySelector('.item-url')?.textContent).toContain('previous');
    expect(el.querySelector('.notice')).not.toBeNull();

    session.setToken(`header.${btoa(JSON.stringify({ sub: 'next-account' }))}.signature`, 600);
    harness.detectChanges();
    expect(el.querySelector('.item-card')).toBeNull();
    expect(el.querySelector('.notice')).toBeNull();
    expect(el.querySelector('.count-badge')?.textContent?.trim()).toBe('0');

    await inboxService.captureShare({ url: 'https://youtu.be/current' });
    session.setUser({ ...user, id: 'next-account' });
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelector('.item-url')?.textContent).toContain('current');
      expect(el.textContent).not.toContain('previous');
    });
  });

  it('discards an earlier account list that resolves after the current list', async () => {
    await inboxService.captureShare({ url: 'https://youtu.be/previous' });
    const previousItems = await inboxService.list();
    let resolvePrevious!: (items: TriagedVideoInboxItem[]) => void;
    const list = vi.spyOn(inboxService, 'list').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePrevious = resolve;
        }),
    );
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/videos');
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(1));

    session.setToken(`header.${btoa(JSON.stringify({ sub: 'next-account' }))}.signature`, 600);
    await inboxService.captureShare({ url: 'https://youtu.be/current' });
    session.setUser({ ...user, id: 'next-account' });
    const el = harness.fixture.nativeElement as HTMLElement;
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelector('.item-url')?.textContent).toContain('current');
    });

    resolvePrevious(previousItems);
    await harness.fixture.whenStable();
    harness.detectChanges();
    expect(el.querySelector('.item-url')?.textContent).toContain('current');
    expect(el.textContent).not.toContain('previous');
  });

  it('closes an open preview when the account changes', async () => {
    await inboxService.captureShare({ url: 'https://www.instagram.com/reel/ABC/' });
    const { harness, el } = await open();
    press(harness, el, '.btn-more');
    el.querySelector<HTMLButtonElement>('.btn-preview')!.click();
    harness.detectChanges();
    expect(el.querySelector('app-video-player')).not.toBeNull();

    session.setUser({ ...user, id: 'next-account' });
    harness.detectChanges();
    session.setUser(user);
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelector('.item-card')).not.toBeNull();
    });
    expect(el.querySelector('app-video-player')).toBeNull();
  });

  it('ends a list and an import in progress on sign out without an error', async () => {
    const { harness, el } = await open();
    const list = vi.spyOn(inboxService, 'list');
    const importLinks = vi.spyOn(inboxService, 'importLinks');
    const input = el.querySelector<HTMLInputElement>('.import-btn input[type=file]')!;
    const file = new File([instagramLinksFixture([REEL_A])], 'links.json');
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    input.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(importLinks).toHaveBeenCalled());
    const listing = inboxService.list();

    session.clear();
    harness.detectChanges();
    await Promise.allSettled([listing, ...list.mock.results.map((result) => result.value)]);
    await Promise.allSettled(importLinks.mock.results.map((result) => result.value));
    await harness.fixture.whenStable();
    harness.detectChanges();

    expect(el.querySelector('.notice')).toBeNull();
    expect(el.querySelector('.item-card')).toBeNull();
    expect(el.querySelector('.loading-state')).toBeNull();
    expect(el.querySelector('.import-btn--busy')).toBeNull();
  });

  it('resolves platform labels using their translation IDs', () => {
    const platforms = ['instagram', 'youtube', 'tiktok', 'twitter'] as const;
    try {
      loadTranslations(
        Object.fromEntries(platforms.map((id) => [`videos.platform.${id}`, `Plataforma ${id}`])),
      );
      for (const platform of platforms)
        expect(platformLabel(platform)).toBe(`Plataforma ${platform}`);
    } finally {
      clearTranslations();
    }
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

  it('adds a link manually using the input field and button', async () => {
    const { harness, el } = await open();
    const input = el.querySelector('.add-input') as HTMLInputElement;
    const form = el.querySelector('.add-form') as HTMLFormElement;

    input.value = 'Veja https://x.com/uniover/status/1234567890';
    input.dispatchEvent(new Event('input'));
    harness.detectChanges();

    form.requestSubmit();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelector('.notice')).not.toBeNull();
    });

    expect(el.querySelector('.notice')?.textContent?.trim()).toBe('Link salvo com sucesso!');
    const items = await inboxService.list();
    expect(items).toHaveLength(1);
    expect(items[0].platform).toBe('twitter');
    expect(items[0].captured_via).toBe('manual');
  });

  it('shows error notice when manual link addition contains no valid URL', async () => {
    const { harness, el } = await open();
    const input = el.querySelector('.add-input') as HTMLInputElement;
    const form = el.querySelector('.add-form') as HTMLFormElement;

    input.value = 'texto sem url';
    input.dispatchEvent(new Event('input'));
    harness.detectChanges();

    form.requestSubmit();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelector('.notice')).not.toBeNull();
    });

    expect(el.querySelector('.notice')?.getAttribute('role')).toBe('alert');
    expect(el.querySelector('.notice')?.classList).toContain('bad');
    expect(el.querySelector('.notice')?.textContent?.trim()).toContain(
      'Nenhum link válido encontrado',
    );
  });

  it('keeps the typed link and allows another try when it cannot be saved', async () => {
    const { harness, el } = await open();
    vi.spyOn(inboxService, 'add').mockRejectedValueOnce(new Error('disk full'));
    submitLink(el, 'https://youtu.be/a');
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelector('.notice.bad')?.textContent).toContain(
        'Não foi possível salvar o link',
      );
      expect(el.querySelector<HTMLInputElement>('.add-input')!.disabled).toBe(false);
    });
    expect(el.querySelector<HTMLInputElement>('.add-input')!.value).toBe('https://youtu.be/a');
    expect(await inboxService.list()).toEqual([]);
  });

  it('keeps the links on the screen and says so when reading them again fails', async () => {
    await inboxService.captureShare({ url: 'https://youtu.be/a' }, 'manual', 'a');
    const { harness, el } = await open();
    vi.spyOn(inboxService, 'list').mockRejectedValueOnce(new Error('blocked'));
    submitLink(el, 'https://youtu.be/b');
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelector('.notice.bad')?.textContent).toContain(
        'Não foi possível carregar os links salvos',
      );
    });
    expect(el.querySelector('.load-failed')).toBeNull();
    expect(el.querySelectorAll('.item-card')).toHaveLength(1);
  });

  it.each(['saved', 'failed'])(
    'shows nothing to the next account when a link of the previous one is %s late',
    async (outcome) => {
      const { harness, el } = await open();
      let settle!: () => void;
      const capture = vi.spyOn(inboxService, 'captureShare').mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            settle = () =>
              outcome === 'saved'
                ? resolve({ triage: 'pending' } as TriagedVideoInboxItem)
                : reject(new Error('disk full'));
          }),
      );
      submitLink(el, 'https://youtu.be/previous');
      await vi.waitFor(() => expect(capture).toHaveBeenCalled());

      session.setUser({ ...user, id: 'next-account' });
      harness.detectChanges();
      const input = el.querySelector<HTMLInputElement>('.add-input')!;
      input.value = 'https://youtu.be/next';
      input.dispatchEvent(new Event('input'));
      settle();
      await harness.fixture.whenStable();
      harness.detectChanges();

      expect(el.querySelector('.notice')).toBeNull();
      expect(input.value).toBe('https://youtu.be/next');
    },
  );

  it('reads nothing and accepts no link from an account without access', async () => {
    session.setUser({ ...user, role: 'guest' });
    const list = vi.spyOn(inboxService, 'list');
    const { el } = await open('/videos?url=https://youtu.be/a');
    expect(list).not.toHaveBeenCalled();
    expect(saveButton(el)).toBeNull();
    expect(el.querySelector<HTMLInputElement>('.add-input')!.disabled).toBe(true);
    expect(el.querySelector<HTMLInputElement>('.import-btn input')!.disabled).toBe(true);
  });

  it('retains a tombstone after discarding an item', async () => {
    await inboxService.add({
      id: 'item-del',
      canonical_url: 'https://www.youtube.com/watch?v=1',
      platform: 'youtube',
      captured_at: new Date().toISOString(),
      raw_text: 'Link',
      captured_via: 'share_target',
      status: 'link_only',
    });

    const { harness, el } = await open();
    expect(el.querySelectorAll('.item-card')).toHaveLength(1);

    const decision = el.querySelector<HTMLSelectElement>('select[aria-label^="Decisão do item"]')!;
    decision.value = 'trash';
    decision.dispatchEvent(new Event('change'));
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelector('.item-card')).toBeNull();
    });

    expect(await inboxService.list()).toMatchObject([{ id: 'item-del', triage: 'trash' }]);
  });

  it('moves between cards and handles decision shortcuts outside text fields', async () => {
    await inboxService.captureShare(
      { url: 'https://youtu.be/earlier', timestamp: 1 },
      'manual',
      'earlier',
    );
    await inboxService.captureShare(
      { url: 'https://youtu.be/later', timestamp: 2 },
      'manual',
      'later',
    );
    const { harness, el } = await open();
    const [later, earlier] = el.querySelectorAll<HTMLElement>('.item-card');
    const press = (element: Element, key: string) =>
      element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));

    later.focus();
    press(later, 'j');
    expect(document.activeElement).toBe(earlier);
    press(earlier, 't');
    press(earlier, 'x');
    await vi.waitFor(async () => {
      expect(await inboxService.list()).toMatchObject([
        { id: 'later', triage: 'pending' },
        { id: 'earlier', triage: 'transcribe', use: { text: true } },
      ]);
    });

    for (const key of ['L', 'J']) {
      const shifted = new KeyboardEvent('keydown', {
        key,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      expect(earlier.dispatchEvent(shifted)).toBe(true);
    }
    expect(document.activeElement).toBe(earlier);

    harness.detectChanges();
    const search = el.querySelector('input[type="search"]')!;
    press(search, 'l');
    expect(await inboxService.list()).toMatchObject([
      { triage: 'pending' },
      { triage: 'transcribe' },
    ]);
  });

  it('moves the active item to its neighbour when a decision removes it from the list', async () => {
    for (const [id, timestamp] of [
      ['a', 3],
      ['b', 2],
      ['c', 1],
    ] as const) {
      await inboxService.captureShare({ url: `https://youtu.be/${id}`, timestamp }, 'manual', id);
    }
    const { harness, el } = await open();
    const press = (element: Element, key: string) =>
      element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    const cards = () => [...el.querySelectorAll<HTMLElement>('.item-card')];

    cards()[1].focus();
    press(cards()[1], 'l');
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(cards()).toHaveLength(2);
    });
    await vi.waitFor(() => expect(document.activeElement).toBe(cards()[1]));
    press(document.activeElement!, 't');
    await vi.waitFor(async () => {
      expect(await inboxService.list()).toMatchObject([
        { id: 'a', triage: 'pending' },
        { id: 'b', triage: 'trash' },
        { id: 'c', triage: 'transcribe' },
      ]);
    });
  });

  it('moves the active item to the previous card when the last one leaves the list', async () => {
    for (const [id, timestamp] of [
      ['a', 2],
      ['b', 1],
    ] as const) {
      await inboxService.captureShare({ url: `https://youtu.be/${id}`, timestamp }, 'manual', id);
    }
    const { harness, el } = await open();
    const cards = () => [...el.querySelectorAll<HTMLElement>('.item-card')];

    cards()[1].focus();
    cards()[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true }));
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(cards()).toHaveLength(1);
    });
    await vi.waitFor(() => expect(document.activeElement).toBe(cards()[0]));
    expect(cards()[0].dataset['id']).toBe('a');
  });

  it('keeps the focus on the first card and ignores a repeated decision key', async () => {
    await inboxService.captureShare({ url: 'https://youtu.be/a' }, 'manual', 'a');
    const { el } = await open();
    const update = vi.spyOn(inboxService, 'updateTriage');
    const card = el.querySelector<HTMLElement>('.item-card')!;
    card.focus();
    card.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true }));
    expect(document.activeElement).toBe(card);
    const held = new KeyboardEvent('keydown', {
      key: 'l',
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    expect(card.dispatchEvent(held)).toBe(false);
    expect(update).not.toHaveBeenCalled();
  });

  it('shows the stored decision again when saving it fails', async () => {
    await inboxService.captureShare({ url: 'https://youtu.be/a' }, 'manual', 'a');
    const { harness, el } = await open();
    vi.spyOn(inboxService, 'updateTriage').mockRejectedValue(new Error('disk full'));
    const decision = el.querySelector<HTMLSelectElement>('select[aria-label^="Decisão do item"]')!;
    decision.value = 'transcribe';
    decision.dispatchEvent(new Event('change'));
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelector('.notice')).not.toBeNull();
      expect(decision.value).toBe('pending');
    });
  });

  it('tells when a manually added link was discarded before', async () => {
    await inboxService.captureShare({ url: 'https://youtu.be/a' }, 'manual', 'a');
    await inboxService.updateTriage('a', () => ({ triage: 'trash' }));
    const { harness, el } = await open();
    const input = el.querySelector('.add-input') as HTMLInputElement;
    input.value = 'https://youtu.be/a';
    input.dispatchEvent(new Event('input'));
    (el.querySelector('.add-form') as HTMLFormElement).requestSubmit();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelector('.notice')?.textContent).toContain('descartado');
    });
  });

  it('shows the stored clips again when saving them fails, and names each control by link', async () => {
    await inboxService.captureShare({ url: 'https://youtu.be/a' }, 'manual', 'a');
    await inboxService.updateTriage('a', () => ({ clips: [{ start: 2, end: 8 }] }));
    const { harness, el } = await open();
    press(harness, el, '.btn-more');
    const clips = el.querySelector<HTMLInputElement>('input[aria-label^="Trechos em segundos"]')!;
    expect(clips.getAttribute('aria-label')).toContain('v=a');
    expect(el.querySelector('.btn-action[aria-pressed]')?.getAttribute('aria-label')).toContain(
      'v=a',
    );
    const stored = '2-8';
    expect(clips.value).toBe(stored);
    vi.spyOn(inboxService, 'updateTriage').mockRejectedValue(new Error('disk full'));
    clips.value = '1-5';
    clips.dispatchEvent(new Event('change'));
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelector('.notice')).not.toBeNull();
      expect(clips.value).toBe(stored);
      expect(clips.value).not.toBe('1-5');
    });
  });

  it('refuses clips that are not ranges and keeps the stored ones', async () => {
    await inboxService.captureShare({ url: 'https://youtu.be/a' }, 'manual', 'a');
    await inboxService.updateTriage('a', () => ({ clips: [{ start: 2, end: 8 }] }));
    const { harness, el } = await open();
    press(harness, el, '.btn-more');
    const update = vi.spyOn(inboxService, 'updateTriage');
    const clips = el.querySelector<HTMLInputElement>('input[aria-label^="Trechos em segundos"]')!;
    clips.value = '8-2';
    clips.dispatchEvent(new Event('change'));
    expect(clips.validationMessage).toContain('Informe intervalos em segundos');
    expect(clips.value).toBe('8-2');
    expect(update).not.toHaveBeenCalled();
    clips.dispatchEvent(new Event('input'));
    expect(clips.validity.valid).toBe(true);
  });

  it('previews an Instagram link with the embed badge and stores a marked clip', async () => {
    await inboxService.captureShare({ url: 'https://www.instagram.com/reel/ABC/' }, 'manual', 'a');
    const { harness, el } = await open();
    press(harness, el, '.btn-more');
    expect(el.querySelector('app-video-player')).toBeNull();
    el.querySelector<HTMLButtonElement>('.btn-preview')!.click();
    harness.detectChanges();
    expect(el.querySelector('.player-badge')).not.toBeNull();
    expect(el.querySelector('app-video-player iframe')).toBeNull();
    expect(el.querySelector('a.player-external')?.getAttribute('href')).toBe(
      'https://www.instagram.com/reel/ABC/',
    );
    const player = harness.fixture.debugElement.query(By.directive(VideoPlayerComponent));
    (player.componentInstance as VideoPlayerComponent).clipMarked.emit({ start: 1.234, end: 5 });
    const clips = el.querySelector<HTMLInputElement>('input[aria-label^="Trechos em segundos"]')!;
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(clips.value).toBe('1.23-5');
    });
    el.querySelector<HTMLButtonElement>('.btn-preview')!.click();
    harness.detectChanges();
    expect(el.querySelector('app-video-player')).toBeNull();
  });

  it('keeps a newer clip value typed while the save is pending', async () => {
    await inboxService.captureShare({ url: 'https://youtu.be/a' }, 'manual', 'a');
    const { harness, el } = await open();
    press(harness, el, '.btn-more');
    const clips = el.querySelector<HTMLInputElement>('input[aria-label^="Trechos em segundos"]')!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    vi.spyOn(inboxService, 'updateTriage').mockImplementation(async () => {
      await gate;
      throw new Error('disk full');
    });
    clips.value = '1-5';
    clips.dispatchEvent(new Event('change'));
    clips.value = '7-9';
    release();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelector('.notice')).not.toBeNull();
    });
    await Promise.resolve();
    expect(clips.value).toBe('7-9');
  });

  it('tells when a shared link was discarded before', async () => {
    await inboxService.captureShare({ url: 'https://youtu.be/a' }, 'manual', 'a');
    await inboxService.updateTriage('a', () => ({ triage: 'trash' }));
    const share = stashPendingShare({ url: 'https://youtu.be/a' })!;
    const { harness, el } = await open(`/videos?share=${share}`);
    await saveShare({ harness, el });
    expect(el.querySelector('.notice')?.textContent).toContain('descartado');
  });

  it('reports a failed clipboard write when copying the decisions', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    });
    await inboxService.captureShare({ url: 'https://youtu.be/a' }, 'manual', 'a');
    const { harness, el } = await open();
    press(harness, el, '.btn-filters');
    const copy = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Copiar Decisões'),
    )!;
    copy.click();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelector('.notice')).not.toBeNull();
    });
  });

  describe('restore of the decisions', () => {
    async function restore(text: string) {
      await inboxService.captureShare({ url: 'https://youtu.be/a' }, 'manual', 'a');
      const page = await open();
      press(page.harness, page.el, '.btn-filters');
      page.el.querySelector<HTMLTextAreaElement>('.backup textarea')!.value = text;
      [...page.el.querySelectorAll<HTMLButtonElement>('.backup button')]
        .find((button) => button.textContent?.includes('Restaurar Decisões'))!
        .click();
      return page;
    }

    it('applies a copied text to the list and counts the unknown codes', async () => {
      const { harness, el } = await restore(
        'TRANSCREVER (2): https://www.youtube.com/watch?v=a, unknown',
      );
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(el.querySelector('.notice.ok')?.textContent).toContain(
          '1 decisões restauradas. 1 códigos sem correspondência.',
        );
        expect(
          el.querySelector<HTMLSelectElement>('select[aria-label^="Decisão do item"]')!.value,
        ).toBe('transcribe');
      });
    });

    it('refuses a text that is not a copy of the decisions', async () => {
      const { harness, el } = await restore('lista de compras');
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(el.querySelector('.notice.bad')?.textContent).toContain(
          'Cole um texto de decisões copiado antes.',
        );
      });
      expect(await inboxService.list()).toMatchObject([{ id: 'a', triage: 'pending' }]);
    });

    it('says the decisions could not be restored when the device refuses the write', async () => {
      vi.spyOn(inboxService, 'restoreTriage').mockRejectedValueOnce(new Error('disk full'));
      const { harness, el } = await restore('TRANSCREVER (1): https://www.youtube.com/watch?v=a');
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(el.querySelector('.notice.bad')?.textContent).toContain(
          'Não foi possível restaurar as decisões.',
        );
      });
    });
  });

  it('copies link to clipboard when clicking copy link button', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    await inboxService.add({
      id: 'item-copy',
      canonical_url: 'https://www.youtube.com/watch?v=123',
      platform: 'youtube',
      captured_at: new Date().toISOString(),
      raw_text: 'Link',
      captured_via: 'share_target',
      status: 'link_only',
    });

    const { harness, el } = await open();
    const copyBtn = el.querySelector('.btn-copy') as HTMLButtonElement;
    copyBtn.click();
    await harness.fixture.whenStable();
    harness.detectChanges();

    expect(writeTextMock).toHaveBeenCalledWith('https://www.youtube.com/watch?v=123');
    expect(copyBtn.textContent?.trim()).toBe('Copiado!');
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

  describe('import from the Instagram export', () => {
    function chooseFile(el: HTMLElement, ...files: File[]): void {
      const input = el.querySelector<HTMLInputElement>('.import-btn input[type=file]')!;
      Object.defineProperty(input, 'files', { configurable: true, value: files });
      input.dispatchEvent(new Event('change'));
    }

    it('imports the links file and lists caption and author without duplicating', async () => {
      const { harness, el } = await open();
      const file = new File([instagramLinksFixture([REEL_A, POST_B])], 'links.json', {
        type: 'application/json',
      });
      chooseFile(el, file);
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(el.querySelectorAll('.item-card')).toHaveLength(2);
      });
      expect(el.querySelector('.notice')?.textContent).toContain('2 novos, 0 já estavam');
      expect(el.textContent).toContain('Receita de pão inventada');
      expect(el.querySelector('.item-author')?.textContent).toBe('@perfil.ficticio');
      expect(el.textContent).toContain('Exportação do Instagram');

      chooseFile(el, file);
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(el.querySelector('.notice')?.textContent).toContain('0 novos, 2 já estavam');
      });
      expect(await inboxService.list()).toHaveLength(2);
    });

    it('imports the export zip, keeping one item per video', async () => {
      const { harness, el } = await open();
      chooseFile(el, new File([await exportZip()], 'instagram-export.zip'));
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(el.querySelectorAll('.item-card')).toHaveLength(2);
      });
      expect(el.querySelector('.notice')?.textContent).toContain('2 novos, 1 já estavam');
      expect(el.textContent).toContain('Treino é top');
    });

    it('names the skipped files when the remaining export files import successfully', async () => {
      const { harness, el } = await open();
      const noSelf = await buildZip([
        {
          name: 'messages/inbox/chat/message_1.json',
          content: JSON.stringify({ participants: [{ name: 'A' }, { name: 'B' }], messages: [] }),
        },
      ]);
      chooseFile(
        el,
        new File([noSelf], 'part-1.zip'),
        new File([await exportZip()], 'part-2.zip'),
        new File([noSelf], 'part-3.zip'),
      );
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(el.querySelectorAll('.item-card')).toHaveLength(2);
      });
      const notice = el.querySelector('.notice')?.textContent;
      expect(notice).toContain('2 novos, 1 já estavam');
      expect(notice).toContain(
        'Arquivos ignorados por falta da conversa com você mesmo: part-1.zip, part-3.zip.',
      );
    });

    it('imports the threads part when another part only holds media', async () => {
      const { harness, el } = await open();
      const mediaOnly = await buildZip([{ name: 'media/photo.jpg', content: 'x' }]);
      chooseFile(
        el,
        new File([await exportZip()], 'part-1.zip'),
        new File([mediaOnly], 'part-2.zip'),
      );
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(el.querySelectorAll('.item-card')).toHaveLength(2);
      });
      expect(el.querySelector('.notice')?.textContent).toContain('part-2.zip');
    });

    it('imports the threads part when a media-only part has no zip extension', async () => {
      const { harness, el } = await open();
      const mediaOnly = await buildZip([{ name: 'media/photo.jpg', content: 'x' }]);
      chooseFile(
        el,
        new File([await exportZip()], 'part-1.zip'),
        new File([mediaOnly], 'part-2.bin'),
      );
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(el.querySelectorAll('.item-card')).toHaveLength(2);
      });
      expect(el.querySelector('.notice')?.textContent).toContain('part-2.bin');
    });

    it('fails the whole import when a part is a corrupt zip', async () => {
      const { harness, el } = await open();
      const corrupt = new Uint8Array(200).fill(7);
      corrupt[0] = 0x50;
      corrupt[1] = 0x4b;
      chooseFile(
        el,
        new File([await exportZip()], 'part-1.zip'),
        new File([corrupt], 'part-2.zip'),
      );
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(el.querySelector('.notice')?.textContent).toContain('entrada inválida');
      });
      expect(await inboxService.list()).toHaveLength(0);
    });

    it('reports the missing self conversation when every part is skipped', async () => {
      const { harness, el } = await open();
      const mediaOnly = await buildZip([{ name: 'media/photo.jpg', content: 'x' }]);
      const noSelf = await buildZip([
        {
          name: 'messages/inbox/x_1/message_1.json',
          content: JSON.stringify({ participants: [{ name: 'A' }, { name: 'B' }], messages: [] }),
        },
      ]);
      chooseFile(el, new File([mediaOnly], 'part-1.zip'), new File([noSelf], 'part-2.zip'));
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(el.querySelector('.notice')?.textContent).toContain('não tem a conversa');
      });
    });

    it.each([
      ['too large', 'O arquivo é grande demais para importar.'],
      ['unsupported compression', 'O ZIP usa um método de compactação incompatível.'],
      ['invalid entry', 'O ZIP tem uma entrada inválida. Baixe a exportação novamente.'],
    ])('explains when a ZIP entry is %s', async (problem, message) => {
      const { harness, el } = await open();
      const zip = await buildZip([{ name: 'messages/inbox/self/message_1.json', content: '{}' }]);
      const bytes = new Uint8Array(await zip.arrayBuffer());
      const view = new DataView(bytes.buffer);
      const directory = view.getUint32(bytes.byteLength - 22 + 16, true);
      if (problem === 'too large') view.setUint32(directory + 24, 64 * 1024 * 1024 + 1, true);
      if (problem === 'unsupported compression') view.setUint16(directory + 10, 99, true);
      if (problem === 'invalid entry') bytes[2] = 0;
      chooseFile(el, new File([bytes], 'instagram-export.zip'));
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(el.querySelector('.notice')?.textContent).toContain(message);
      });
      expect(await inboxService.list()).toHaveLength(0);
    });

    it('explains when the only ZIP has no messages', async () => {
      const { harness, el } = await open();
      const mediaOnly = await buildZip([{ name: 'media/photo.jpg', content: 'x' }]);
      chooseFile(el, new File([mediaOnly], 'instagram-export.zip'));
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(el.querySelector('.notice.bad')?.textContent).toContain('O ZIP não tem mensagens.');
      });
    });

    it('allows another import after the links could not be saved', async () => {
      const { harness, el } = await open();
      vi.spyOn(inboxService, 'importLinks').mockRejectedValueOnce(new Error('disk full'));
      chooseFile(el, new File([instagramLinksFixture([REEL_A])], 'links.json'));
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(el.querySelector('.notice.bad')?.textContent).toContain(
          'Não foi possível importar os links.',
        );
        expect(el.querySelector('.import-btn--busy')).toBeNull();
      });
    });

    it('counts the refused links of an import apart from the saved ones', async () => {
      const { harness, el } = await open();
      const refused = { ...POST_B, url: 'javascript:void(0)' };
      chooseFile(el, new File([instagramLinksFixture([REEL_A, refused])], 'links.json'));
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(el.querySelector('.notice.ok')?.textContent).toContain('1 links recusados.');
        expect(el.querySelectorAll('.item-card')).toHaveLength(1);
      });
    });

    it('explains when the file is not an export links list', async () => {
      const { harness, el } = await open();
      chooseFile(el, new File(['{"schema":"outro"}'], 'x.json'));
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(el.querySelector('.notice')?.textContent).toContain(
          'não é uma lista de links da exportação',
        );
      });
      expect(el.querySelector('.empty-state')).not.toBeNull();
    });
  });
});
