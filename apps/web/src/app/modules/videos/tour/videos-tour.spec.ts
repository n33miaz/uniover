import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { IDBFactory as FakeIDBFactory, IDBKeyRange as FakeIDBKeyRange } from 'fake-indexeddb';
import { SessionState } from '../../../core/session/session-state';
import { DEFAULT_TOUR_CONFIG, TOUR_CONFIG } from '../../../shared/ui/tour/tour-step';
import { TourService } from '../../../shared/ui/tour/tour.service';
import { VIDEO_INBOX_DB_FACTORY, VideoInboxDb } from '../video-inbox-db';
import { VideoInboxPage } from '../video-inbox.page';
import { VideoInboxService } from '../video-inbox.service';
import { VIDEOS_TOUR } from './videos-tour';

describe('Videos tour', () => {
  beforeEach(() => {
    localStorage.clear();
    // jsdom has no layout: what is in the document counts as drawn.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 9, 9));
  });
  afterEach(() => {
    TestBed.inject(SessionState).clear();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  async function open({ links = [] as string[], url = '/videos', enabled = true } = {}) {
    const indexedDB = new FakeIDBFactory();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'videos', component: VideoInboxPage }]),
        VideoInboxService,
        {
          provide: TOUR_CONFIG,
          useValue: { ...DEFAULT_TOUR_CONFIG, enabled, autoOpen: false },
        },
        {
          provide: VIDEO_INBOX_DB_FACTORY,
          useValue: (account: string) =>
            new VideoInboxDb(`videos-tour-${account}`, { indexedDB, IDBKeyRange: FakeIDBKeyRange }),
        },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: 'videos-tour-account',
      email: 'u@example.com',
      displayName: 'U',
      role: 'guest',
      permissions: ['module:tv'],
    });
    const inbox = TestBed.inject(VideoInboxService);
    for (const text of links) await inbox.captureShare({ text }, 'manual');
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    const root = harness.fixture.nativeElement as HTMLElement;
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(root.querySelector('.loading-state')).toBeNull();
    });
    return { harness, root, inbox };
  }

  /** The steps whose control the screen really drew. */
  const steps = (root: HTMLElement) =>
    VIDEOS_TOUR.steps
      .filter((step) => root.ownerDocument.querySelector(step.anchor!))
      .map((step) => step.id);
  const ready = (root: HTMLElement) => root.ownerDocument.querySelector(VIDEOS_TOUR.ready);
  const entry = (root: HTMLElement) =>
    [...root.querySelectorAll('button')].find((el) => el.textContent?.trim() === 'Ver o Tour');

  it('has the steps of an empty box and the ones of a box with links', () => {
    expect(VIDEOS_TOUR.steps.map((step) => [step.id, step.title, step.text])).toEqual([
      ['add', 'Cole um link', 'Cole o link do vídeo e toque em Salvar.'],
      ['import', 'Traga do Instagram', 'Importe a sua exportação e os links entram de uma vez.'],
      [
        'share',
        'Salve de outros apps',
        'No Android, compartilhe um link com o UniOver e ele aparece aqui.',
      ],
      ['find', 'Ache de novo', 'Busque por legenda, autor ou código, ou use os filtros.'],
      ['open', 'Seu link guardado', 'Abra o vídeo ou copie o link com um toque.'],
      ['decide', 'Decida o destino', 'Escolha transcrever, manter ou descartar cada link.'],
    ]);
    expect(VIDEOS_TOUR.steps.every((step) => step.anchor && step.art)).toBe(true);
  });

  it('explains how links get in while there is none', async () => {
    const { root } = await open();
    expect(ready(root)).not.toBeNull();
    expect(steps(root)).toEqual(['add', 'import', 'share']);
  });

  it('explains what to do with the links once there are some', async () => {
    const { root } = await open({ links: ['https://youtu.be/video123'] });
    expect(ready(root)).not.toBeNull();
    expect(steps(root)).toEqual(['add', 'find', 'open', 'decide']);
  });

  it('points at no link while the filters hide them all', async () => {
    const { harness, root } = await open({ links: ['https://youtu.be/video123'] });
    const search = root.querySelector<HTMLInputElement>('input[type="search"]')!;
    search.value = 'nothing like it';
    search.dispatchEvent(new Event('input'));
    harness.detectChanges();
    expect(steps(root)).toEqual(['add', 'find']);
  });

  it('waits for the question and the notice about a shared link', async () => {
    const { harness, root } = await open({ url: '/videos?url=https://youtu.be/video123' });
    expect(root.querySelector('.share-confirm')).not.toBeNull();
    expect(ready(root)).toBeNull();
    root.querySelector<HTMLButtonElement>('[data-action="save-share"]')!.click();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(root.querySelector('.share-confirm')).toBeNull();
    });
    expect(root.querySelector('.notice')).not.toBeNull();
    expect(ready(root)).toBeNull();
    await vi.waitFor(
      () => {
        harness.detectChanges();
        expect(ready(root)).not.toBeNull();
      },
      { timeout: 4500 },
    );
  });

  it('waits while the person writes in the box', async () => {
    const { root } = await open();
    const input = root.querySelector<HTMLInputElement>('.add-form input')!;
    input.focus();
    expect(ready(root)).toBeNull();
    input.blur();
    expect(ready(root)).not.toBeNull();
  });

  it('opens again from the screen, with a dot until it is seen to the end', async () => {
    const { harness, root } = await open();
    const tours = TestBed.inject(TourService);
    expect(entry(root)!.querySelector('.ui-dot')).not.toBeNull();

    entry(root)!.click();
    await vi.waitFor(() => expect(tours.open()?.tour).toBe(VIDEOS_TOUR));
    tours.markDone();
    tours.close();
    harness.detectChanges();
    expect(entry(root)!.querySelector('.ui-dot')).toBeNull();
  });

  it('has no entry with the tours turned off', async () => {
    const { root } = await open({ enabled: false });
    expect(ready(root)).not.toBeNull();
    expect(entry(root)).toBeUndefined();
  });

  it('keeps the shortcuts of the list away from a dialog over it', async () => {
    const { root, inbox } = await open({ links: ['https://youtu.be/video123'] });
    const dialog = document.createElement('dialog');
    const title = dialog.appendChild(document.createElement('h2'));
    root.append(dialog);
    const press = (target: Element, key: string) =>
      target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

    // `false`: the list took the key.
    expect(press(title, 'l')).toBe(true);
    expect(await inbox.list()).toMatchObject([{ triage: 'pending' }]);
    expect(press(root.querySelector('.item-card')!, 'l')).toBe(false);
    await vi.waitFor(async () => expect(await inbox.list()).toMatchObject([{ triage: 'trash' }]));
  });
});
