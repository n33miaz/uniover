import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../../core/session/session-state';
import { TvLivreStore } from './livre-store';
import { createLivreStore, failure, makeLivreFakes, settle, view } from './livre-store-test-kit';
import { DEFAULT_LIVRE_CONFIG, TvLivreView } from './livre-types';

describe('TvLivreStore', () => {
  const calls: string[] = [];
  const fakes = makeLivreFakes();
  const { api, reducer } = fakes;
  let store: TvLivreStore;

  beforeEach(() => {
    calls.length = 0;
    store = createLivreStore(fakes);
  });

  afterEach(() => localStorage.clear());

  async function open() {
    store.start();
    await settle();
  }

  describe('photo', () => {
    const jpeg = new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' });

    it('reduces, sends, and makes the photo the background', async () => {
      await open();
      reducer.mockResolvedValue({
        status: 'ok',
        blob: jpeg,
        size: { width: 10, height: 10 },
        quality: 0.85,
      });
      api.putPhoto.mockResolvedValue(undefined);
      expect(await store.choosePhoto(new Blob(['png']))).toBe(true);
      expect(api.putPhoto).toHaveBeenCalledWith(jpeg);
      expect(store.view()?.hasPhoto).toBe(true);
      expect(store.draft()?.wallpaper.type).toBe('photo');
      expect(store.photoUrl()).toMatch(/^data:image\/jpeg;base64,/);
    });

    it.each([
      ['invalid', 'Não deu para ler esta foto.'],
      ['too-big', 'A foto continua grande demais mesmo reduzida.'],
    ] as const)('sends nothing when the photo is %s', async (status, text) => {
      await open();
      reducer.mockResolvedValue({ status });
      expect(await store.choosePhoto(new Blob(['x']))).toBe(false);
      expect(api.putPhoto).not.toHaveBeenCalled();
      expect(store.notice()).toEqual({ kind: 'error', text });
      expect(store.view()?.hasPhoto).toBe(false);
    });

    it('translates what the server says when sending the photo fails', async () => {
      await open();
      reducer.mockResolvedValue({
        status: 'ok',
        blob: jpeg,
        size: { width: 1, height: 1 },
        quality: 0.5,
      });
      api.putPhoto.mockRejectedValue(failure(413));
      expect(await store.choosePhoto(new Blob(['x']))).toBe(false);
      expect(store.notice()?.text).toContain('grande demais');
      expect(store.draft()?.wallpaper.type).toBe('gradient');
    });

    it('goes back to the gradient when the photo is removed while it is the background', async () => {
      api.get.mockResolvedValue(
        view({
          hasPhoto: true,
          config: {
            ...DEFAULT_LIVRE_CONFIG,
            wallpaper: { ...DEFAULT_LIVRE_CONFIG.wallpaper, type: 'photo' },
          },
        }),
      );
      api.photo.mockResolvedValue(jpeg);
      await open();
      await vi.waitFor(() => expect(store.photoUrl()).toMatch(/^data:image\/jpeg/));
      api.deletePhoto.mockResolvedValue(undefined);
      expect(await store.removePhoto()).toBe(true);
      expect(store.view()?.hasPhoto).toBe(false);
      expect(store.photoUrl()).toBeNull();
      expect(store.draft()?.wallpaper.type).toBe('gradient');
    });

    it('works without the thumbnail when reading the photo fails', async () => {
      api.get.mockResolvedValue(view({ hasPhoto: true }));
      api.photo.mockRejectedValue(new Error('x'));
      await open();
      await settle();
      expect(store.view()?.hasPhoto).toBe(true);
      expect(store.photoUrl()).toBeNull();
    });
  });

  describe('editing', () => {
    it('ignores a color that is not #rrggbb', async () => {
      await open();
      store.setColor(0, 'vermelho');
      expect(store.draft()?.wallpaper.colors[0]).toBe('#1b2440');
      store.setColor(1, '#AABBCC');
      expect(store.draft()?.wallpaper.colors).toEqual(['#1b2440', '#aabbcc']);
    });

    it('keeps the sleep time between 0 and 720 minutes', async () => {
      await open();
      store.setSleepMax(30);
      expect(store.draft()?.sleep.maxMinutes).toBe(30);
      store.setSleepMax(5000);
      expect(store.draft()?.sleep.maxMinutes).toBe(720);
      store.setSleepMax(-4);
      expect(store.draft()?.sleep.maxMinutes).toBe(0);
      store.setSleepMax(Number.NaN);
      expect(store.draft()?.sleep.maxMinutes).toBe(0);
    });

    it('clears the notice of the last request as soon as the person edits again', async () => {
      await open();
      api.sleep.mockResolvedValue(undefined);
      await store.sleep();
      expect(store.notice()).not.toBeNull();
      store.setDim(0.4);
      expect(store.notice()).toBeNull();
    });
  });

  describe('another account', () => {
    it('forgets everything and reads again for the one who is using the screen', async () => {
      await open();
      store.setAppChosen('com.exemplo.alfa', true);
      expect(store.view()).not.toBeNull();
      api.get.mockResolvedValue(view({ version: '9.9.9' }));
      TestBed.inject(SessionState).setUser({
        id: 'outra-conta',
        email: 'outra@exemplo.com',
        displayName: 'Outra',
        role: 'owner',
      });
      await settle();
      await settle();
      expect(api.get).toHaveBeenCalledTimes(2);
      expect(store.view()?.version).toBe('9.9.9');
      expect(store.draft()?.apps.items).toEqual([]);
    });

    it('throws away an answer that arrives after the change', async () => {
      let late!: (value: TvLivreView) => void;
      api.get.mockReturnValueOnce(new Promise<TvLivreView>((resolve) => (late = resolve)));
      TestBed.tick();
      store.start();
      TestBed.inject(SessionState).setUser({
        id: 'outra-conta',
        email: 'outra@exemplo.com',
        displayName: 'Outra',
        role: 'owner',
      });
      await settle();
      late(view({ version: 'velha' }));
      await settle();
      expect(store.view()?.version).not.toBe('velha');
    });
  });
});
