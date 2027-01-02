import { TestBed } from '@angular/core/testing';
import { PcPrefs } from '../data/pc-prefs';
import { PcKeysOpen } from '../ui/pc-bottom-keys-state';
import { type FakePcStore } from '../pc-test-kit';
import { MousePage } from './mouse.page';
import { useMousePage } from './mouse.page-test-kit';

describe('MousePage', () => {
  let prefs: PcPrefs;
  let store: FakePcStore;
  let fixture: ReturnType<typeof TestBed.createComponent<MousePage>>;
  let root: HTMLElement;
  const page = useMousePage();
  const { pad, button, pointer } = page;

  beforeEach(() => {
    ({ prefs, store, fixture, root } = page);
  });

  it('makes room for the corner arrow beside the click buttons while the bottom keys are closed', () => {
    const buttons = () => root.querySelector('.buttons')!.classList;
    expect(buttons()).not.toContain('beside-arrow');
    TestBed.inject(PcKeysOpen).set('mouse', false);
    fixture.detectChanges();
    expect(buttons()).toContain('beside-arrow');
  });

  it('explains itself to a screen reader and points to the buttons', () => {
    expect(pad().getAttribute('aria-labelledby')).toBe('pad-help');
    const help = root.querySelector('#pad-help')!.textContent ?? '';
    expect(help).toContain('Touchpad');
    expect(help).toContain('teclado aberto');
    expect(help).toContain('aperte Esc');
  });

  it('one finger sliding moves the pointer and never clicks', () => {
    pointer('pointerdown', 1, 100, 100, 0);
    pointer('pointermove', 1, 120, 100, 16);
    pointer('pointerup', 1, 120, 100, 32);
    expect(store.beginGesture).toHaveBeenCalledTimes(1);
    expect(store.movePointer).toHaveBeenCalledWith(20, 0, 16);
    expect(store.click).not.toHaveBeenCalled();
    expect(store.endGesture).toHaveBeenCalledTimes(1);
  });

  it('a quick still touch is a left click', () => {
    pointer('pointerdown', 1, 100, 100, 0);
    pointer('pointerup', 1, 100, 100, 90);
    expect(store.click).toHaveBeenCalledExactlyOnceWith('LEFT');
    expect(store.movePointer).not.toHaveBeenCalled();
  });

  it('two fingers sliding scroll, and a quick still touch of both is a right click', () => {
    pointer('pointerdown', 1, 100, 100, 0);
    pointer('pointerdown', 2, 140, 100, 0);
    pointer('pointermove', 1, 100, 130, 16);
    pointer('pointermove', 2, 140, 130, 16);
    pointer('pointerup', 1, 100, 130, 40);
    pointer('pointerup', 2, 140, 130, 40);
    expect(store.scrollPointer).toHaveBeenCalled();
    expect(store.movePointer).not.toHaveBeenCalled();
    expect(store.endGesture).toHaveBeenCalledTimes(1);

    store.click.mockClear();
    pointer('pointerdown', 1, 100, 100, 1_000);
    pointer('pointerdown', 2, 140, 100, 1_010);
    pointer('pointerup', 1, 100, 100, 1_080);
    pointer('pointerup', 2, 140, 100, 1_090);
    expect(store.click).toHaveBeenCalledExactlyOnceWith('RIGHT');
  });

  it('does not react while the PC is not connected', () => {
    store.phase.set('offline');
    fixture.detectChanges();
    pointer('pointerdown', 1, 100, 100, 0);
    pointer('pointerup', 1, 100, 100, 50);
    expect(store.click).not.toHaveBeenCalled();
    expect(store.beginGesture).not.toHaveBeenCalled();
    expect(
      [...root.querySelectorAll<HTMLButtonElement>('.buttons button')].every((b) => b.disabled),
    ).toBe(true);
  });

  it('a cancelled gesture clicks nothing and still sends what was waiting', () => {
    pointer('pointerdown', 1, 100, 100, 0);
    pointer('pointercancel', 1, 100, 100, 20);
    expect(store.click).not.toHaveBeenCalled();
    expect(store.endGesture).toHaveBeenCalledTimes(1);
  });

  it('the Left and Right buttons click, and Drag holds the left button', () => {
    button('Esquerdo').click();
    button('Direito').click();
    expect(store.click.mock.calls).toEqual([['LEFT'], ['RIGHT']]);
    button('Arrastar').click();
    expect(store.toggleDrag).toHaveBeenCalledTimes(1);
  });

  it('shows Drag as pressed while the button is held', () => {
    store.dragging.set(true);
    fixture.detectChanges();
    expect(button('Arrastar').getAttribute('aria-pressed')).toBe('true');
  });

  it('works from the keyboard: arrows move, Enter clicks', () => {
    pad().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(store.movePointer).toHaveBeenCalledWith(10, 0, 16);
    pad().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(store.click).toHaveBeenCalledExactlyOnceWith('LEFT');
  });

  it('leaving the tab leaves a locked button to the shell, which knows where the person goes', () => {
    store.dragging.set(true);
    fixture.destroy();
    expect(store.release).not.toHaveBeenCalled();
  });

  it('scrolling passes the time of each step, so a faster swipe can scroll farther', () => {
    pointer('pointerdown', 1, 100, 100, 0);
    pointer('pointerdown', 2, 140, 100, 0);
    pointer('pointermove', 1, 100, 130, 40);
    pointer('pointermove', 2, 140, 130, 40);
    // O centro anda 15 px a cada dedo que se mexe; o primeiro passo leva os 40 ms desde o toque.
    expect(store.scrollPointer.mock.calls.map(([, dy, elapsed]) => [dy, elapsed])).toEqual([
      [15, 40],
      [15, 0],
    ]);
  });

  describe('Drag button while the PC goes away', () => {
    const dragButton = () => button('Arrastar');

    it('is never disabled while the button is held, so the release is always reachable', () => {
      store.dragging.set(true);
      store.phase.set('offline');
      fixture.detectChanges();
      expect(dragButton().disabled).toBe(false);
      dragButton().click();
      expect(store.toggleDrag).toHaveBeenCalledTimes(1);
    });

    it('is disabled when nothing is held and the PC is away, like the other buttons', () => {
      store.phase.set('offline');
      fixture.detectChanges();
      expect(dragButton().disabled).toBe(true);
    });
  });

  describe('settings', () => {
    const gear = () => root.querySelector<HTMLButtonElement>('.settings')!;
    const sheet = () => root.querySelector<HTMLDialogElement>('dialog');
    const settle = async () => {
      await fixture.whenStable();
      fixture.detectChanges();
    };

    it('the corner button is outside the surface, so touching it never starts a gesture', () => {
      expect(gear().getAttribute('aria-label')).toBe('Ajustes do touchpad');
      expect(pad().contains(gear())).toBe(false);
      gear().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      expect(store.beginGesture).not.toHaveBeenCalled();
    });

    it('opens the sheet and closes it again', async () => {
      expect(sheet()).toBeNull();
      gear().click();
      await settle();
      expect(sheet()?.hasAttribute('open')).toBe(true);
      root.querySelector<HTMLButtonElement>('dialog .footer button')!.click();
      await settle();
      expect(sheet()).toBeNull();
    });

    it('one touch on the corner button reaches the sensitivity, with the rest behind More settings', async () => {
      gear().click();
      await settle();
      expect(root.querySelector('dialog #pad-sensitivity')).not.toBeNull();
      expect(root.querySelector('dialog #scroll-sensitivity')).not.toBeNull();
      const more = [...root.querySelectorAll<HTMLButtonElement>('dialog button')].find(
        (item) => item.textContent?.trim() === 'Mais Ajustes',
      );
      expect(more).toBeTruthy();
    });
  });

  describe('first-use hint and optional buttons', () => {
    it('draws the three gestures until the first touch, and never again', () => {
      prefs.set({ hintSeen: false });
      fixture.detectChanges();
      expect(root.querySelectorAll('.hints svg')).toHaveLength(3);
      pointer('pointerdown', 1, 100, 100, 0);
      pointer('pointerup', 1, 100, 100, 50);
      fixture.detectChanges();
      expect(root.querySelector('.hints')).toBeNull();
      expect(prefs.hintSeen()).toBe(true);
    });

    it('has no Left and Right buttons unless the person turns them on', () => {
      expect(root.querySelector('.buttons')).not.toBeNull();
      prefs.set({ clickButtons: false });
      fixture.detectChanges();
      expect(root.querySelector('.buttons')).toBeNull();
    });

    it('fills the screen: the shell reads this from the page', () => {
      expect(fixture.componentInstance.fillsScreen).toBe(true);
    });
  });
});
