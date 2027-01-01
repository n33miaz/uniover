import { TestBed } from '@angular/core/testing';
import { PcInput } from '../data/pc-input';
import { PcPrefs } from '../data/pc-prefs';
import { type FakePcStore } from '../pc-test-kit';
import { MousePage } from './mouse.page';
import { useMousePage } from './mouse.page-test-kit';

describe('MousePage', () => {
  let prefs: PcPrefs;
  let store: FakePcStore;
  let fixture: ReturnType<typeof TestBed.createComponent<MousePage>>;
  let root: HTMLElement;
  const page = useMousePage();
  const { tapKeyboard, barKey } = page;

  beforeEach(() => {
    ({ prefs, store, fixture, root } = page);
  });

  it('never draws the row of keys at rest, in any state of the PC; it comes and goes with the phone keyboard', () => {
    const row = () => root.querySelector('app-pc-action-bar');
    prefs.set({ clickButtons: false });
    for (const phase of ['loading', 'offline', 'unavailable', 'ready'] as const) {
      store.phase.set(phase);
      fixture.detectChanges();
      expect(row(), phase).toBeNull();
      expect(root.querySelector('.buttons'), phase).toBeNull();
    }
    window.dispatchEvent(new Event('orientationchange'));
    fixture.detectChanges();
    expect(row()).toBeNull();
    tapKeyboard();
    fixture.detectChanges();
    expect(row()).not.toBeNull();
    tapKeyboard();
    fixture.detectChanges();
    expect(row()).toBeNull();
  });

  it('closes the panel of keys with the keyboard: without the row nothing could close it', () => {
    barKey('Mais teclas').click();
    fixture.detectChanges();
    expect(root.querySelector('app-pc-key-panel')).not.toBeNull();
    tapKeyboard();
    fixture.detectChanges();
    expect(root.querySelector('app-pc-key-panel')).toBeNull();
  });

  describe('Backspace held down on a PC with pc.key.v2 (real pending counts)', () => {
    const erase = () => barKey('Apagar');
    const down = () => erase().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    const up = () => erase().dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
    const flushAll = async () => {
      for (let round = 0; round < 8; round++) await Promise.resolve();
    };

    beforeEach(() =>
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }),
    );
    afterEach(() => vi.useRealTimers());

    it('sends no batch while a request is still pending, so at most one batch is left to run after the finger lifts', async () => {
      store.capabilities.set(['pc.key.v2']);
      fixture.detectChanges();
      let answer: () => void = () => undefined;
      // O primeiro toque fica sem resposta: há um pedido pendente.
      store.sendKey.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answer = () => resolve(null);
          }),
      );
      down();
      await vi.advanceTimersByTimeAsync(420 + 120 * 20);
      // Vinte rodadas se passaram e nenhum lote saiu: nada empilhou atrás do pedido pendente.
      expect(store.sendKey.mock.calls).toEqual([['BACKSPACE', []]]);

      // O pedido responde; o que foi devido sai em UM lote, de no máximo oito.
      store.sendKey.mockImplementation(() => new Promise(() => undefined)); // o lote também fica pendente
      answer();
      await vi.advanceTimersByTimeAsync(120);
      await flushAll();
      expect(store.sendKey.mock.calls).toHaveLength(2);
      const [, , options] = store.sendKey.mock.calls[1] as unknown as [
        string,
        unknown,
        { repeat: number },
      ];
      expect(options.repeat).toBeGreaterThanOrEqual(2);
      expect(options.repeat).toBeLessThanOrEqual(8);

      // O lote não responde: nada mais sai, e soltar o dedo encerra tudo.
      await vi.advanceTimersByTimeAsync(120 * 20);
      expect(store.sendKey.mock.calls).toHaveLength(2);
      up();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(store.sendKey.mock.calls).toHaveLength(2);
    });

    it('on a PC without the capability the old rule stays: up to two keys pending', async () => {
      store.sendKey.mockImplementation(() => new Promise(() => undefined));
      down();
      await vi.advanceTimersByTimeAsync(420 + 140 * 10);
      up();
      // O toque e uma repetição: com duas pendentes a rodada pula, como sempre, e nenhum pedido leva `repeat`.
      expect(TestBed.inject(PcInput).pending).toBe(2);
      expect(store.sendKey.mock.calls.every((call) => call.length === 2)).toBe(true);
    });
  });

  describe('the panel of keys and the switcher', () => {
    it('the panel button is off while the Alt is held, and the panel does not reopen over the switcher bar', () => {
      store.capabilities.set(['pc.key.v2']);
      store.heldKeys.set(['ALT']);
      fixture.detectChanges();
      const more = barKey('Mais teclas');
      expect(more.disabled).toBe(true);
      more.click();
      fixture.detectChanges();
      expect(root.querySelector('app-pc-key-panel')).toBeNull();
      store.heldKeys.set([]);
      fixture.detectChanges();
      expect(more.disabled).toBe(false);
    });

    const bar = barKey;
    const panelButton = (selector: string) => root.querySelector<HTMLButtonElement>(selector);

    it('a PC without pc.key.v2 has no button for the new keys in the panel', () => {
      bar('Mais teclas').click();
      fixture.detectChanges();
      expect(root.querySelector('app-pc-key-panel')).not.toBeNull();
      expect(panelButton('[data-more-toggle]')).toBeNull();
    });

    it('a PC with it has the button, and the panel offers the digits and "Alt+Tab"', () => {
      store.capabilities.set(['pc.key.v2']);
      bar('Mais teclas').click();
      fixture.detectChanges();
      panelButton('[data-more-toggle]')!.click();
      fixture.detectChanges();
      expect(panelButton('[data-key="D5"]')).not.toBeNull();
      expect(panelButton('[data-switch-window]')).not.toBeNull();
    });

    it('"Alt+Tab" holds the Alt and gives the first Tab, and the panel closes when the Alt is held (the bar takes its place)', async () => {
      store.capabilities.set(['pc.key.v2']);
      bar('Mais teclas').click();
      fixture.detectChanges();
      panelButton('[data-more-toggle]')!.click();
      fixture.detectChanges();
      panelButton('[data-switch-window]')!.click();
      for (let round = 0; round < 8; round++) await Promise.resolve();
      expect(store.sendKey.mock.calls).toEqual([
        ['ALT', [], { action: 'DOWN' }],
        ['TAB', []],
      ]);
      store.heldKeys.set(['ALT']); // o store segurou
      fixture.detectChanges();
      expect(root.querySelector('app-pc-key-panel')).toBeNull();
    });
  });
});
