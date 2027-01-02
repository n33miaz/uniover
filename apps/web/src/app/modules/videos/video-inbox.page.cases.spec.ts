import { LOCALE_ID } from '@angular/core';
import { By } from '@angular/platform-browser';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { IDBFactory as FakeIDBFactory, IDBKeyRange as FakeIDBKeyRange } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionState } from '../../core/session/session-state';
import { clearPendingShare } from './pending-share-storage';
import { VIDEO_INBOX_DB_FACTORY, VideoInboxDb } from './video-inbox-db';
import { VideoInboxPage } from './video-inbox.page';
import { VideoPlayerComponent } from './video-player.component';
import { VideoInboxService } from './video-inbox.service';

describe('VideoInboxPage decisions', () => {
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

  function press(harness: RouterTestingHarness, el: HTMLElement, selector: string): void {
    el.querySelector<HTMLButtonElement>(selector)!.click();
    harness.detectChanges();
  }

  afterEach(() => {
    session.clear();
    clearPendingShare();
    vi.restoreAllMocks();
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
});
