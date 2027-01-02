import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { IDBFactory as FakeIDBFactory, IDBKeyRange as FakeIDBKeyRange } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VIDEOS_ROUTES } from './videos.routes';
import { authGuard } from '../../core/auth/auth.guard';
import { AuthService } from '../../core/auth/auth.service';
import { safeNextUrl } from '../../core/auth/next-url';
import { SessionState } from '../../core/session/session-state';
import {
  PENDING_SHARE_STORAGE_KEY,
  clearPendingShare,
  peekPendingShare,
  stashPendingShare,
} from './pending-share-storage';
import { MAX_SHARE_PARAM_LENGTH } from './share-input-limits';
import { ShareTargetPage } from './share-target.page';
import { VIDEO_INBOX_DB_FACTORY, VideoInboxDb } from './video-inbox-db';
import { VideoInboxService } from './video-inbox.service';

@Component({ template: '' })
class BlankComponent {}

/** The record the PC clipboard page reads (`modules/pc/data/pending-pc-text.ts`): one module never imports another. */
const PENDING_PC_TEXT_KEY = 'uniover.pc.pending_text';

describe('ShareTargetPage', () => {
  let authStatus: 'anonymous' | 'authenticated' | 'pending';
  let accountRole: 'owner' | 'guest' | null;
  let accountPermissions: readonly string[] | null;
  let currentAccountId: string | null;
  let fakeIdb: IDBFactory;

  let harness: RouterTestingHarness;

  async function start(url: string): Promise<void> {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'videos/compartilhar', component: ShareTargetPage },
          { path: 'videos', canMatch: [authGuard], children: VIDEOS_ROUTES },
          { path: 'pc/area-de-transferencia', component: BlankComponent },
          { path: 'entrar', component: BlankComponent },
          { path: '', component: BlankComponent },
        ]),
        VideoInboxService,
        {
          provide: AuthService,
          useFactory: () => {
            const router = TestBed.inject(Router);
            return {
              init: async () => undefined,
              admit: async () => undefined,
              status: () => authStatus,
              // Mesmo filtro de `?next=` usado pelo login real.
              loginUrlTree: (next: string) =>
                router.createUrlTree(['/entrar'], {
                  queryParams: { next: safeNextUrl(next, 'http://localhost') },
                }),
            };
          },
        },
        {
          provide: SessionState,
          useValue: {
            role: () => accountRole,
            knownPermissions: () => accountPermissions,
            accountId: () => currentAccountId,
            needsWelcome: () => false,
          },
        },
        {
          provide: VIDEO_INBOX_DB_FACTORY,
          useValue: (accountId: string) =>
            new VideoInboxDb(`share-test-${accountId}`, {
              indexedDB: fakeIdb,
              IDBKeyRange: FakeIDBKeyRange,
            }),
        },
      ],
    });

    harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
  }

  async function open(url: string): Promise<void> {
    await start(url);
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(TestBed.inject(Router).url).not.toContain('/videos/compartilhar');
      expect(harness.fixture.nativeElement.querySelector('.loading-state')).toBeNull();
    });
  }

  const saveButton = () =>
    (harness.fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      '[data-action="save-share"]',
    );

  /** Waits for the inbox to ask about the link, checks that nothing was saved yet and confirms. */
  async function saveShare(): Promise<void> {
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(saveButton()).not.toBeNull();
    });
    expect(await TestBed.inject(VideoInboxService).list()).toEqual([]);
    saveButton()!.click();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(saveButton()).toBeNull();
    });
  }

  beforeEach(() => {
    fakeIdb = new FakeIDBFactory();
    authStatus = 'authenticated';
    accountRole = 'owner';
    accountPermissions = null;
    currentAccountId = 'test-account';
    clearPendingShare();
    sessionStorage.removeItem(PENDING_PC_TEXT_KEY);
  });

  afterEach(() => {
    clearPendingShare();
    sessionStorage.removeItem(PENDING_PC_TEXT_KEY);
  });

  it('stashes pending share and redirects to login when anonymous user shares', async () => {
    authStatus = 'anonymous';

    await open(
      '/videos/compartilhar?url=&text=Veja+https%3A%2F%2Fyoutu.be%2FdQw4w9WgXcQ&title=Musica',
    );

    const pending = peekPendingShare();
    expect(pending).not.toBeNull();
    expect(pending?.text).toBe('Veja https://youtu.be/dQw4w9WgXcQ');
    expect(pending?.title).toBe('Musica');

    const router = TestBed.inject(Router);
    const next = router.parseUrl(router.url).queryParams['next'];
    expect(next).toBe(`/videos/compartilhar?share=${pending!.id}`);
    authStatus = 'authenticated';
    await router.navigateByUrl(next);
    await saveShare();
    const service = TestBed.inject(VideoInboxService);
    expect(await service.list()).toHaveLength(1);
    expect((await service.list())[0].canonical_url).toBe(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    );
    expect(peekPendingShare()).toBeNull();
  });

  it('navigates to /videos and saves the share after the confirmation when authorized', async () => {
    authStatus = 'authenticated';
    accountRole = 'owner';

    await open(
      '/videos/compartilhar?url=https%3A%2F%2Fwww.instagram.com%2Freel%2FC3abc123%2F&title=Reel',
    );

    const router = TestBed.inject(Router);
    expect(router.url).toBe('/videos');
    await saveShare();

    const inboxService = TestBed.inject(VideoInboxService);
    const items = await inboxService.list();
    expect(items).toHaveLength(1);
    expect(items[0].canonical_url).toBe('https://www.instagram.com/reel/C3abc123/');
    expect(items[0].platform).toBe('instagram');
    expect(items[0].captured_via).toBe('share_target');
  });

  it('does not consume an unrelated pending share on empty share-target entry', async () => {
    stashPendingShare({
      url: 'https://x.com/uniover/status/1234567890',
      text: 'Texto pendente',
    });

    authStatus = 'authenticated';
    accountRole = 'owner';

    await open('/videos/compartilhar');

    const router = TestBed.inject(Router);
    expect(router.url).toBe('/videos');

    const inboxService = TestBed.inject(VideoInboxService);
    const items = await inboxService.list();
    expect(items).toHaveLength(0);
    expect(peekPendingShare()?.url).toBe('https://x.com/uniover/status/1234567890');
  });

  it.each([
    ['title', 'Receita da semana'],
    ['url', 'javascript:alert(1)'],
  ])('says no valid link was found when the shared %s has none', async (field, value) => {
    await open(`/videos/compartilhar?${field}=${encodeURIComponent(value)}`);

    const notice = harness.fixture.nativeElement.querySelector('.notice');
    expect(notice?.textContent?.trim()).toBe('Nenhum link válido encontrado no texto informado.');
    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/videos'));
    expect(await TestBed.inject(VideoInboxService).list()).toEqual([]);
    expect(sessionStorage.length).toBe(0);
    expect(localStorage.length).toBe(0);
  });

  it('says no valid link was found after sign-in without carrying the shared text', async () => {
    authStatus = 'anonymous';
    await open('/videos/compartilhar?text=Lista+de+compras&title=Mercado');

    const router = TestBed.inject(Router);
    expect(router.url).not.toMatch(/Lista|compras|Mercado/);
    expect(sessionStorage.length).toBe(0);
    expect(localStorage.length).toBe(0);

    authStatus = 'authenticated';
    await harness.navigateByUrl(router.parseUrl(router.url).queryParams['next']);
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(harness.fixture.nativeElement.querySelector('.notice')?.textContent).toContain(
        'Nenhum link válido encontrado',
      );
    });
  });

  it.each(['/videos', '/videos/compartilhar', '/videos/compartilhar?url=&text=+&title='])(
    'says nothing when %s brings no content',
    async (url) => {
      await open(url);

      expect(TestBed.inject(Router).url).toBe('/videos');
      expect(harness.fixture.nativeElement.querySelector('.empty-state')).not.toBeNull();
      expect(harness.fixture.nativeElement.querySelector('.notice')).toBeNull();
    },
  );

  it('does not stash a share whose url carries credentials', async () => {
    authStatus = 'anonymous';
    await open('/videos/compartilhar?url=https%3A%2F%2Fuser%3Asecret%40youtu.be%2Fabc');
    expect(peekPendingShare()).toBeNull();
    expect(sessionStorage.length).toBe(0);
    expect(localStorage.length).toBe(0);
    const router = TestBed.inject(Router);
    expect(router.parseUrl(router.url).queryParams['next']).toBe(
      '/videos/compartilhar?share=no-link',
    );
  });

  it('preserves the share until account permissions are known', async () => {
    accountRole = null;
    await open('/videos/compartilhar?url=https%3A%2F%2Fyoutu.be%2Fabc');

    const router = TestBed.inject(Router);
    expect(router.url).toBe('/');
    const pending = peekPendingShare();
    expect(pending?.url).toBe('https://youtu.be/abc');

    accountRole = 'owner';
    await router.navigateByUrl(`/videos?share=${pending!.id}`);
    await saveShare();
    expect(await TestBed.inject(VideoInboxService).list()).toHaveLength(1);
    expect(peekPendingShare()).toBeNull();
  });

  it.each([
    ['permissions', 'test-account'],
    ['account', null],
  ])(
    'asks about a share interrupted by unknown %s on a later plain inbox visit',
    async (_, initialAccountId) => {
      accountRole = null;
      currentAccountId = initialAccountId;
      await open('/videos/compartilhar?url=https%3A%2F%2Fyoutu.be%2Fabc');
      const router = TestBed.inject(Router);
      expect(router.url).toBe('/');

      accountRole = 'owner';
      currentAccountId = 'test-account';
      await router.navigateByUrl('/videos');
      await saveShare();
      expect(await TestBed.inject(VideoInboxService).list()).toHaveLength(1);
      expect(sessionStorage.length).toBe(0);
      expect(peekPendingShare()).toBeNull();
    },
  );

  it('does not hand an interrupted share to another account', async () => {
    accountRole = null;
    await open('/videos/compartilhar?url=https%3A%2F%2Fyoutu.be%2Fabc');

    accountRole = 'owner';
    currentAccountId = 'other-account';
    await harness.navigateByUrl('/videos');
    // A lista vazia só aparece depois que a página terminou de processar a entrada.
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(harness.fixture.nativeElement.querySelector('.empty-state')).not.toBeNull();
    });
    const service = TestBed.inject(VideoInboxService);
    expect(await service.list()).toEqual([]);
    expect(peekPendingShare()?.url).toBe('https://youtu.be/abc');
  });

  it('resumes the interrupted share instead of the one written by another tab', async () => {
    accountRole = null;
    await open('/videos/compartilhar?url=https%3A%2F%2Fyoutu.be%2Fmine');
    const other = { id: 'other-tab', timestamp: Date.now(), url: 'https://youtu.be/other' };
    localStorage.setItem(PENDING_SHARE_STORAGE_KEY, JSON.stringify(other));

    accountRole = 'owner';
    await TestBed.inject(Router).navigateByUrl('/videos');
    await saveShare();
    const service = TestBed.inject(VideoInboxService);
    expect(await service.list()).toHaveLength(1);
    expect((await service.list())[0].raw_text).toBe('https://youtu.be/mine');
    expect(peekPendingShare(other.id)).not.toBeNull();
  });

  it('does not show the links of one account to another on the same device', async () => {
    await open('/videos/compartilhar?url=https%3A%2F%2Fyoutu.be%2Ffirst');
    await saveShare();
    const service = TestBed.inject(VideoInboxService);
    expect(await service.list()).toHaveLength(1);

    currentAccountId = 'other-account';
    expect(await service.list()).toEqual([]);
    await harness.navigateByUrl('/videos/compartilhar?url=https%3A%2F%2Fyoutu.be%2Fsecond');
    await saveShare();
    expect(await service.list()).toHaveLength(1);
    expect((await service.list())[0].raw_text).toBe('https://youtu.be/second');

    currentAccountId = 'test-account';
    expect((await service.list()).map((item) => item.raw_text)).toEqual(['https://youtu.be/first']);
  });

  it('truncates parameters exceeding MAX_SHARE_PARAM_LENGTH before stashing', async () => {
    authStatus = 'anonymous';

    const oversized = 'A'.repeat(MAX_SHARE_PARAM_LENGTH + 500);
    const urlSafe = encodeURIComponent(oversized);
    await open(`/videos/compartilhar?text=${urlSafe}&title=${urlSafe}`);

    const pending = peekPendingShare();
    // The cut text has no link, so there is nothing to keep.
    expect(pending).toBeNull();
    const { clampShareParam } = await import('./share-input-limits');
    const truncated = clampShareParam(oversized)!;
    expect(truncated.length).toBe(MAX_SHARE_PARAM_LENGTH);
    expect(truncated).toBe(oversized.slice(0, MAX_SHARE_PARAM_LENGTH));
  });

  it('does not throw or hang when receiving very large share parameters', async () => {
    authStatus = 'authenticated';
    accountRole = 'owner';

    const huge = 'https://youtu.be/abc ' + 'x'.repeat(MAX_SHARE_PARAM_LENGTH * 2);
    const urlSafe = encodeURIComponent(huge);
    await open(`/videos/compartilhar?text=${urlSafe}`);

    const router = TestBed.inject(Router);
    expect(router.url).toBe('/videos');
  });

  describe('a text without a link', () => {
    const TEXT = 'Lista de compras: arroz e feijão';
    const SHARED = `/videos/compartilhar?text=${encodeURIComponent(TEXT)}&title=Mercado`;
    const root = () => harness.fixture.nativeElement as HTMLElement;
    const button = (action: string) =>
      root().querySelector<HTMLButtonElement>(`button[data-action="${action}"]`);
    const preview = () => root().querySelector<HTMLTextAreaElement>('textarea');

    async function ask(url = SHARED): Promise<void> {
      await start(url);
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(button('pc')).not.toBeNull();
      });
    }

    it('asks before sending it to the PC, with nothing stored and the text out of the address', async () => {
      await ask();

      expect(button('pc')?.textContent?.trim()).toBe('Enviar para o PC');
      expect(button('cancel')?.textContent?.trim()).toBe('Cancelar');
      expect(preview()?.value).toBe(TEXT);
      expect(preview()?.readOnly).toBe(true);
      expect(TestBed.inject(Router).url).toBe('/videos/compartilhar');
      expect(sessionStorage.length).toBe(0);
      expect(localStorage.length).toBe(0);
    });

    it('keeps the text in this tab and opens the PC clipboard page', async () => {
      await ask();
      button('pc')!.click();
      await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/pc/area-de-transferencia'));

      expect(JSON.parse(sessionStorage.getItem(PENDING_PC_TEXT_KEY)!)).toEqual({
        accountId: 'test-account',
        text: TEXT,
        cut: false,
        timestamp: expect.any(Number),
      });
      expect(localStorage.length).toBe(0);
    });

    it('drops the text on "Cancelar"', async () => {
      await ask();
      button('cancel')!.click();
      await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/'));
      expect(sessionStorage.length).toBe(0);
    });

    it('stays on the question when the browser does not keep the text', async () => {
      await ask();
      const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('full', 'QuotaExceededError');
      });
      button('pc')!.click();
      harness.detectChanges();
      setItem.mockRestore();

      expect(root().querySelector('[role="alert"]')?.textContent).toContain('Copie o texto');
      expect(TestBed.inject(Router).url).toBe('/videos/compartilhar');
    });

    it('shows markup as plain text', async () => {
      const markup = '<img src=x onerror=alert(1)>';
      await ask(`/videos/compartilhar?text=${encodeURIComponent(markup)}`);
      expect(preview()?.value).toBe(markup);
      expect(root().querySelector('img')).toBeNull();
    });

    it('replaces the question when another text is shared to the open page', async () => {
      await ask();
      await harness.navigateByUrl('/videos/compartilhar?text=Outro');
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(preview()?.value).toBe('Outro');
      });
      expect(TestBed.inject(Router).url).toBe('/videos/compartilhar');
    });

    it('takes a link shared while the question is open to Videos', async () => {
      await ask();
      await harness.navigateByUrl('/videos/compartilhar?url=https%3A%2F%2Fyoutu.be%2Fabc');
      await saveShare();
      expect(await TestBed.inject(VideoInboxService).list()).toHaveLength(1);
      expect(TestBed.inject(Router).url).toBe('/videos');
    });

    it('never asks when the text has a link', async () => {
      await open('/videos/compartilhar?text=Veja+https%3A%2F%2Fyoutu.be%2Fabc');
      expect(TestBed.inject(Router).url).toBe('/videos');
      expect(sessionStorage.getItem(PENDING_PC_TEXT_KEY)).toBeNull();
    });
  });

  describe('of a guest', () => {
    const LINK = 'https://youtu.be/abc';
    const SHARED = `/videos/compartilhar?url=${encodeURIComponent(LINK)}`;
    const root = () => harness.fixture.nativeElement as HTMLElement;
    const heading = () => root().querySelector('h1')?.textContent?.trim();
    const preview = () => root().querySelector<HTMLTextAreaElement>('textarea')?.value;

    /** Opens the address and waits for the page to say something. */
    async function share(url: string): Promise<void> {
      if (harness) await harness.navigateByUrl(url);
      else await start(url);
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(heading()).toBeTruthy();
      });
    }

    async function expectNothingKept(): Promise<void> {
      expect(peekPendingShare()).toBeNull();
      expect(sessionStorage.length).toBe(0);
      expect(localStorage.length).toBe(0);
      expect(await TestBed.inject(VideoInboxService).list()).toEqual([]);
    }

    beforeEach(() => {
      harness = undefined!;
      accountRole = 'guest';
      accountPermissions = ['module:pc'];
    });

    it.each([
      ['a link', SHARED, LINK],
      [
        'a text with a link',
        `/videos/compartilhar?text=Veja%20${LINK}&title=Musica`,
        `Veja ${LINK}`,
      ],
      ['a text without the link that came apart', `${SHARED}&text=Veja`, `Veja\n${LINK}`],
      ['a text that repeats the link', `${SHARED}&text=Veja%20${LINK}`, `Veja ${LINK}`],
      ['a text without a link', '/videos/compartilhar?text=Lista', 'Lista'],
      ['only a title', '/videos/compartilhar?title=Receita', 'Receita'],
    ])('with a PC is asked about %s, with nothing kept', async (_case, url, text) => {
      await share(url);
      expect(heading()).toBe('Enviar este texto para o PC?');
      expect(preview()).toBe(text);
      expect(root().textContent).not.toContain('não tem link');
      expect(TestBed.inject(Router).url).toBe('/videos/compartilhar');
      await expectNothingKept();
    });

    it('with a PC sends the link to its clipboard page', async () => {
      await share(SHARED);
      root().querySelector<HTMLButtonElement>('[data-action="pc"]')!.click();
      await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/pc/area-de-transferencia'));
      expect(JSON.parse(sessionStorage.getItem(PENDING_PC_TEXT_KEY)!).text).toBe(LINK);
      expect(peekPendingShare()).toBeNull();
    });

    it('is still asked while the list of permissions is not known', async () => {
      accountPermissions = null;
      await share(SHARED);
      expect(preview()).toBe(LINK);
      await expectNothingKept();
    });

    it.each([SHARED, '/videos/compartilhar?text=Lista'])(
      'without a PC is told there is nowhere to open %s, with a way to Início',
      async (url) => {
        accountPermissions = ['module:tv'];
        await share(url);
        expect(heading()).toBe('Não há onde abrir isto aqui.');
        expect(root().querySelector('textarea')).toBeNull();
        expect(TestBed.inject(Router).url).toBe('/videos/compartilhar');
        await expectNothingKept();
        root().querySelector<HTMLAnchorElement>('a[href="/"]')!.click();
        await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/'));
      },
    );

    it('goes to Início when nothing was shared', async () => {
      await open('/videos/compartilhar');
      expect(TestBed.inject(Router).url).toBe('/');
    });

    it('with a PC goes to Início when what waited for the sign-in is gone', async () => {
      await open('/videos/compartilhar?share=no-link');
      expect(TestBed.inject(Router).url).toBe('/');
    });

    it.each([
      ['with a PC', ['module:pc'], 'Enviar este texto para o PC?'],
      ['without a PC', ['module:tv'], 'Não há onde abrir isto aqui.'],
    ])('%s loses the link that waited for the sign-in', async (_case, permissions, expected) => {
      authStatus = 'anonymous';
      accountRole = null;
      await open(SHARED);
      expect(peekPendingShare()?.url).toBe(LINK);

      authStatus = 'authenticated';
      accountRole = 'guest';
      accountPermissions = permissions;
      const router = TestBed.inject(Router);
      await share(router.parseUrl(router.url).queryParams['next']);
      expect(heading()).toBe(expected);
      await expectNothingKept();
    });
  });

  describe('unsafe protocol rejection in share target', () => {
    it('does not stash pending share when url has javascript: scheme', async () => {
      authStatus = 'anonymous';
      await open('/videos/compartilhar?url=javascript%3Aalert(1)');
      expect(peekPendingShare()).toBeNull();
    });

    it('does not stash pending share when text has javascript: scheme', async () => {
      authStatus = 'anonymous';
      await open('/videos/compartilhar?text=javascript%3Aalert(document.cookie)');
      expect(peekPendingShare()).toBeNull();
    });

    it('does not stash pending share when url has data: scheme', async () => {
      authStatus = 'anonymous';
      await open(
        '/videos/compartilhar?url=data%3Atext%2Fhtml%2C%3Cscript%3Ealert(1)%3C%2Fscript%3E',
      );
      expect(peekPendingShare()).toBeNull();
    });

    it('does not stash pending share when url has blob: scheme', async () => {
      authStatus = 'anonymous';
      await open('/videos/compartilhar?url=blob%3Ahttps%3A%2F%2Fexample.com%2Fuuid');
      expect(peekPendingShare()).toBeNull();
    });

    it('does not stash pending share when url has file: scheme', async () => {
      authStatus = 'anonymous';
      await open('/videos/compartilhar?url=file%3A%2F%2F%2Fetc%2Fpasswd');
      expect(peekPendingShare()).toBeNull();
    });

    it('does not save to storage when authenticated and url has javascript: scheme', async () => {
      authStatus = 'authenticated';
      accountRole = 'owner';
      await open('/videos/compartilhar?url=javascript%3Aalert(1)');
      const inboxService = TestBed.inject(VideoInboxService);
      expect(await inboxService.list()).toHaveLength(0);
    });
  });
});
