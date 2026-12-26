import { TestBed } from '@angular/core/testing';
import { PcArmed } from '../data/pc-armed';
import { PcPrefs } from '../data/pc-prefs';
import { PcStore } from '../data/pc-store';
import { FAILURE, FakePcStore, createFakePcStore } from '../pc-test-kit';
import { MediaPage } from './media.page';

describe('MediaPage', () => {
  let store: FakePcStore;
  let fixture: ReturnType<typeof TestBed.createComponent<MediaPage>>;
  let root: HTMLElement;

  const named = (label: string) =>
    [...root.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.getAttribute('aria-label') === label || b.textContent?.trim() === label,
    )!;
  const tab = (id: string) =>
    root.querySelector<HTMLButtonElement>(`[role="tab"][data-mode="${id}"]`)!;
  const flush = async () => {
    for (let round = 0; round < 8; round++) await Promise.resolve();
  };

  function press(label: string, type: 'pointerdown' | 'pointerup' = 'pointerdown') {
    const event = new MouseEvent(type, { bubbles: true, button: 0 });
    Object.assign(event, { pointerType: 'touch' });
    named(label).dispatchEvent(event);
  }

  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    store = createFakePcStore();
    TestBed.configureTestingModule({ providers: [{ provide: PcStore, useValue: store }] });
    fixture = TestBed.createComponent(MediaPage);
    fixture.detectChanges();
    root = fixture.nativeElement;
  });

  afterEach(() => {
    fixture.destroy();
    vi.useRealTimers();
    localStorage.clear();
  });

  describe('modes', () => {
    it('has Play and Slides in one tab list, with Play open', () => {
      expect([...root.querySelectorAll('[role="tab"]')].map((b) => b.textContent?.trim())).toEqual([
        'Tocar',
        'Slides',
      ]);
      expect(tab('play').getAttribute('aria-selected')).toBe('true');
      expect(tab('slides').getAttribute('aria-selected')).toBe('false');
      expect(root.querySelector('[role="tabpanel"]')?.getAttribute('aria-labelledby')).toBe(
        'pc-mode-play',
      );
      expect(named('Faixa anterior')).toBeDefined();
      expect(root.querySelector('app-pc-slides-panel')).toBeNull();
    });

    it('switches the panel: Slides has neither the player nor the volume', () => {
      expect(root.querySelector('app-pc-volume')).not.toBeNull();
      tab('slides').click();
      fixture.detectChanges();
      expect(root.querySelector('app-pc-slides-panel')).not.toBeNull();
      expect(root.querySelector('app-pc-volume')).toBeNull();
      expect(named('Faixa anterior')).toBeUndefined();
      expect(tab('slides').getAttribute('aria-selected')).toBe('true');
      expect(tab('slides').getAttribute('tabindex')).toBe('0');
      expect(tab('play').getAttribute('tabindex')).toBe('-1');
    });

    it('the arrow keys move between the modes, with the focus, and wrap around', async () => {
      const key = (value: string) =>
        root
          .querySelector('[role="tab"][aria-selected="true"]')!
          .dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true }));
      key('ArrowRight');
      fixture.detectChanges();
      expect(tab('slides').getAttribute('aria-selected')).toBe('true');
      key('ArrowRight');
      fixture.detectChanges();
      expect(tab('play').getAttribute('aria-selected')).toBe('true');
      key('ArrowLeft');
      fixture.detectChanges();
      expect(tab('slides').getAttribute('aria-selected')).toBe('true');
      key('Enter');
      expect(tab('slides').getAttribute('aria-selected')).toBe('true');
    });
  });

  describe('Now playing', () => {
    it('appears in Play, not in Slides, only for a PC that declared it', () => {
      expect(root.querySelector('app-pc-now-playing .now')).toBeNull();
      store.capabilities.set(['pc.media.state.v1']);
      fixture.detectChanges();
      expect(root.querySelector('app-pc-now-playing .now')).not.toBeNull();
      tab('slides').click();
      fixture.detectChanges();
      expect(root.querySelector('app-pc-now-playing')).toBeNull();
    });

    it('the big button follows what the PC says: Pause while it plays, Play while paused', async () => {
      const track = { title: 'Faixa', artist: 'Artista', app: 'Player.exe' };
      store.nowPlaying.mockResolvedValue({ ...track, status: 'playing' });
      const toggle = () => root.querySelector<HTMLButtonElement>('[data-action="toggle"]')!;
      expect(toggle().getAttribute('aria-label')).toBe('Tocar ou pausar');
      const drawing = () => toggle().querySelector('path')?.getAttribute('d');
      const play = drawing();

      store.capabilities.set(['pc.media.state.v1']);
      fixture.detectChanges();
      await flush();
      fixture.detectChanges();
      expect(toggle().getAttribute('aria-label')).toBe('Pausar');
      expect(drawing()).not.toBe(play);

      store.nowPlaying.mockResolvedValue({ ...track, status: 'paused' });
      toggle().click();
      await flush();
      vi.advanceTimersByTime(1000);
      await flush();
      fixture.detectChanges();
      expect(store.sendMedia).toHaveBeenCalledExactlyOnceWith('PLAY_PAUSE');
      expect(toggle().getAttribute('aria-label')).toBe('Tocar');
      expect(drawing()).toBe(play);
    });

    it('asks again shortly after the PC confirmed a track key, but not after the volume', async () => {
      store.capabilities.set(['pc.media.state.v1']);
      fixture.detectChanges();
      await flush();
      const asked = store.nowPlaying.mock.calls.length;
      named('Mudo').click();
      await flush();
      vi.advanceTimersByTime(1000);
      await flush();
      expect(store.nowPlaying).toHaveBeenCalledTimes(asked);

      named('Próxima faixa').click();
      await flush();
      vi.advanceTimersByTime(1000);
      await flush();
      expect(store.nowPlaying).toHaveBeenCalledTimes(asked + 1);
    });

    it('does not ask again after a key the PC refused', async () => {
      store.capabilities.set(['pc.media.state.v1']);
      fixture.detectChanges();
      await flush();
      const asked = store.nowPlaying.mock.calls.length;
      store.sendMedia.mockResolvedValueOnce(FAILURE);
      named('Próxima faixa').click();
      await flush();
      vi.advanceTimersByTime(1000);
      await flush();
      expect(store.nowPlaying).toHaveBeenCalledTimes(asked);
    });
  });

  describe('the player', () => {
    const cell = (id: string) => root.querySelector<HTMLButtonElement>(`[data-shortcut="${id}"]`)!;
    const openMore = () => {
      root.querySelector<HTMLButtonElement>('app-pc-fold h3 button')!.click();
      fixture.detectChanges();
    };

    it('has the track, 10 seconds and play in one row, in this order', () => {
      expect(
        [...root.querySelectorAll('app-pc-transport button')].map((b) =>
          b.getAttribute('aria-label'),
        ),
      ).toEqual([
        'Faixa anterior',
        'Voltar 10 segundos',
        'Tocar ou pausar',
        'Avançar 10 segundos',
        'Próxima faixa',
      ]);
    });

    it('jumps 10 seconds with the keys of a video player, without what is armed on the mouse', async () => {
      TestBed.inject(PcArmed).toggle('CTRL');
      named('Voltar 10 segundos').click();
      named('Avançar 10 segundos').click();
      await flush();
      expect(store.sendKey.mock.calls).toEqual([
        ['J', []],
        ['L', []],
      ]);
      expect(store.sendMedia).not.toHaveBeenCalled();
    });

    it('keeps every other video command one tap away, under "Mais Controles do Vídeo"', async () => {
      const fold = root.querySelector('app-pc-fold')!;
      expect(fold.querySelector('.name')?.textContent).toBe('Mais Controles do Vídeo');
      expect(root.querySelector('[data-shortcut]')).toBeNull();
      openMore();
      const buttons = [...fold.querySelectorAll<HTMLButtonElement>('.ui-collapse button')];
      expect(fold.querySelector('.count')?.textContent).toBe(String(buttons.length));
      expect(buttons.map((b) => b.textContent?.trim())).toEqual([
        'Voltar 5 s',
        'Avançar 5 s',
        'Tela Cheia do Vídeo',
        'Legendas',
        'Volume − do Player',
        'Volume + do Player',
        'Mudo do Player',
        'Tocar com Espaço',
        'Parar',
      ]);
      for (const button of buttons) {
        button.click();
        await flush();
      }
      expect(store.sendKey.mock.calls).toEqual([
        ['LEFT', []],
        ['RIGHT', []],
        ['F', []],
        ['C', []],
        ['DOWN', []],
        ['UP', []],
        ['M', []],
        ['SPACE', []],
      ]);
      expect(store.sendMedia).toHaveBeenCalledExactlyOnceWith('STOP');
      openMore();
      expect(root.querySelector('[data-shortcut]')).toBeNull();
    });

    it('with the Alt of the window switcher held the keys are off, and the media commands are not', async () => {
      store.heldKeys.set(['ALT']);
      fixture.detectChanges();
      openMore();
      const off = ['Voltar 10 segundos', 'Avançar 10 segundos', 'Voltar 5 s', 'Tocar com Espaço'];
      for (const label of off) expect(named(label).disabled, label).toBe(true);
      named('Voltar 10 segundos').click();
      cell('video-mute').click();
      await flush();
      expect(store.sendKey).not.toHaveBeenCalled();
      expect(TestBed.inject(PcPrefs).videoHintSeen()).toBe(false);
      for (const label of ['Faixa anterior', 'Tocar ou pausar', 'Próxima faixa', 'Mudo', 'Parar'])
        expect(named(label).disabled, label).toBe(false);
    });

    describe('the warning that the player needs focus', () => {
      const warning = () => root.querySelector('.hint')?.textContent?.trim();
      const seen = () => TestBed.inject(PcPrefs).videoHintSeen();

      it('goes away for good with the first key of the player', () => {
        expect(warning()).toBe('O player precisa estar em foco.');
        named('Voltar 10 segundos').click();
        fixture.detectChanges();
        expect(warning()).toBeUndefined();
        expect(seen()).toBe(true);
        fixture.destroy();
        fixture = TestBed.createComponent(MediaPage);
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.hint')).toBeNull();
      });

      it('stays after a media command, which needs no focus, and after a touch that did not go out', () => {
        named('Tocar ou pausar').click();
        expect(seen()).toBe(false);
        store.phase.set('offline');
        fixture.detectChanges();
        named('Voltar 10 segundos').click();
        expect(seen()).toBe(false);
        store.phase.set('ready');
        fixture.detectChanges();
        openMore();
        named('Parar').click();
        expect(seen()).toBe(false);
        cell('video-fullscreen').click();
        expect(seen()).toBe(true);
      });
    });

    it('the transport buttons, mute and stop send the media commands', () => {
      openMore();
      named('Tocar ou pausar').click();
      named('Próxima faixa').click();
      named('Faixa anterior').click();
      named('Mudo').click();
      named('Parar').click();
      expect(store.sendMedia.mock.calls.map(([action]) => action)).toEqual([
        'PLAY_PAUSE',
        'NEXT',
        'PREVIOUS',
        'MUTE',
        'STOP',
      ]);
    });

    it('a short press on the volume sends one step and never repeats', async () => {
      press('Aumentar o volume');
      press('Aumentar o volume', 'pointerup');
      await vi.advanceTimersByTimeAsync(2_000);
      expect(store.sendMedia).toHaveBeenCalledTimes(1);
      expect(store.sendMedia).toHaveBeenCalledWith('VOLUME_UP');
    });

    it('holding the volume repeats it until the finger leaves', async () => {
      press('Diminuir o volume');
      await vi.advanceTimersByTimeAsync(420 + 190 * 3);
      const held = store.sendMedia.mock.calls.length;
      expect(held).toBeGreaterThanOrEqual(3);
      expect(store.sendMedia.mock.calls.every(([action]) => action === 'VOLUME_DOWN')).toBe(true);
      press('Diminuir o volume', 'pointerup');
      await vi.advanceTimersByTimeAsync(2_000);
      expect(store.sendMedia).toHaveBeenCalledTimes(held);
    });

    it('keeps repeating while a step is still waiting for the PC, up to three at once, and goes on as they come back', async () => {
      const answers: (() => void)[] = [];
      store.sendMedia.mockImplementation(
        () => new Promise((resolve) => answers.push(() => resolve(null))),
      );
      press('Aumentar o volume');
      // O primeiro passo vem no toque e a repetição começa depois: com a rede lenta, nenhum voltou e já há três no ar.
      await vi.advanceTimersByTimeAsync(420 + 190 * 8);
      expect(store.sendMedia).toHaveBeenCalledTimes(3);
      // Uma resposta volta: a repetição, que seguia viva, ocupa a vaga na rodada seguinte.
      answers[0]();
      await vi.advanceTimersByTimeAsync(190);
      expect(store.sendMedia).toHaveBeenCalledTimes(4);
      // E o teto segue valendo: mais rodadas sem resposta não mandam além de três em voo.
      await vi.advanceTimersByTimeAsync(190 * 5);
      expect(store.sendMedia).toHaveBeenCalledTimes(4);
      press('Aumentar o volume', 'pointerup');
    });

    it('the repeat stops when the PC drops, with the finger still down, and does not come back with it', async () => {
      press('Aumentar o volume');
      await vi.advanceTimersByTimeAsync(420 + 190 * 2);
      store.phase.set('offline');
      fixture.detectChanges();
      const sent = store.sendMedia.mock.calls.length;
      await vi.advanceTimersByTimeAsync(190 * 5);
      expect(store.sendMedia).toHaveBeenCalledTimes(sent);
      store.phase.set('ready');
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(190 * 5);
      expect(store.sendMedia).toHaveBeenCalledTimes(sent);
    });

    it('the repeat stops when the mode changes, with the finger still down', async () => {
      press('Aumentar o volume');
      await vi.advanceTimersByTimeAsync(420 + 190 * 2);
      tab('slides').click();
      fixture.detectChanges();
      const sent = store.sendMedia.mock.calls.length;
      await vi.advanceTimersByTimeAsync(190 * 5);
      expect(store.sendMedia).toHaveBeenCalledTimes(sent);
    });

    it('keyboard and screen reader activation (a click with no pointer) also change the volume', () => {
      named('Aumentar o volume').click();
      expect(store.sendMedia).toHaveBeenCalledExactlyOnceWith('VOLUME_UP');
    });
  });

  describe('favorites', () => {
    it('shows no favorites section when the PC offers none', () => {
      expect(root.querySelector('.apps')).toBeNull();
    });

    it('lists the favorites of the PC in a grid and opens the chosen one, in any mode', async () => {
      store.apps.set([
        { id: 'navegador', label: 'Navegador' },
        { id: 'notas', label: 'Notas' },
      ]);
      tab('slides').click();
      fixture.detectChanges();
      expect([...root.querySelectorAll('.app .name')].map((b) => b.textContent?.trim())).toEqual([
        'Navegador',
        'Notas',
      ]);
      expect([...root.querySelectorAll('.app .badge')].map((b) => b.textContent?.trim())).toEqual([
        'N',
        'N',
      ]);
      root.querySelector<HTMLButtonElement>('[data-app="notas"]')!.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(store.launch).toHaveBeenCalledExactlyOnceWith('notas');
    });

    it('leaves the failure of a favorite to the notice of the module, told once', async () => {
      store.apps.set([{ id: 'notas', label: 'Notas' }]);
      store.launch.mockResolvedValueOnce(FAILURE);
      fixture.detectChanges();
      root.querySelector<HTMLButtonElement>('[data-app="notas"]')!.click();
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();
      expect(root.textContent).not.toContain('O PC está desconectado.');
      expect(root.querySelector<HTMLButtonElement>('[data-app="notas"]')!.disabled).toBe(false);
    });
  });

  it('every command button is disabled while the PC is not connected (the mode tabs still work)', async () => {
    store.phase.set('offline');
    store.apps.set([{ id: 'notas', label: 'Notas' }]);
    fixture.detectChanges();
    root.querySelector<HTMLButtonElement>('app-pc-fold h3 button')!.click();
    fixture.detectChanges();
    // O cronômetro e abrir o grupo são só da tela (não mandam nada ao PC): ficam de fora.
    const buttons = (): HTMLButtonElement[] =>
      [...root.querySelectorAll<HTMLButtonElement>('button:not([role="tab"])')].filter(
        (b) => !b.closest('app-pc-slide-timer, h3'),
      );
    expect(buttons().length).toBeGreaterThan(15);
    expect(buttons().every((b) => b.disabled)).toBe(true);
    tab('slides').click();
    fixture.detectChanges();
    await flush();
    expect(buttons().length).toBeGreaterThan(3);
    expect(buttons().every((b) => b.disabled)).toBe(true);
  });
});
