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

  afterEach(() => {
    session.clear();
    clearPendingShare();
    vi.restoreAllMocks();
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
