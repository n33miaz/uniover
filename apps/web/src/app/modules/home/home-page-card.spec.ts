import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { ModulePrefs } from '../../core/modules/module-prefs';
import { HOME_CARD_CONTROLS } from './home-card-controls';
import { homeKit, pointer, saveModules } from './home-page-test-kit';

@Component({ template: '<button type="button">+</button>' })
class FakeControls {}

describe('HomePage: the large card', () => {
  let kit: ReturnType<typeof homeKit>;

  beforeEach(() => {
    localStorage.clear();
    kit = homeKit();
  });
  afterEach(() => localStorage.clear());

  const swipe = (el: HTMLElement, from: [number, number], to: [number, number]) => {
    const track = el.querySelector<HTMLElement>('app-home-deck .track')!;
    track.dispatchEvent(pointer('pointerdown', ...from));
    track.dispatchEvent(pointer('pointermove', (from[0] + to[0]) / 2, (from[1] + to[1]) / 2));
    track.dispatchEvent(pointer('pointermove', ...to));
    track.dispatchEvent(pointer('pointerup', ...to));
  };

  it('a tap on an icon brings its card, and the open button opens that module', async () => {
    const home = await kit.open();
    expect(home.current()).toBe('tv');
    await home.tap('shopping');
    expect(home.current()).toBe('shopping');
    expect(home.marked()).toBe('shopping');
    const open = home.el.querySelector<HTMLAnchorElement>('article.current a.card-link')!;
    expect(open.textContent?.trim()).toBe('Abrir Compras');
    expect(open.getAttribute('href')).toBe('/compras');
    const go = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    open.click();
    expect(go).toHaveBeenCalledTimes(1);
  });

  it('a swipe changes the card and the bar follows', async () => {
    const home = await kit.open();
    swipe(home.el, [300, 200], [120, 205]);
    await home.settled();
    expect(home.current()).toBe('training');
    expect(home.marked()).toBe('training');
    swipe(home.el, [100, 200], [280, 205]);
    await home.settled();
    expect(home.current()).toBe('tv');
  });

  it('a swipe that ends on the button does not open the module', async () => {
    const home = await kit.open();
    const go = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    swipe(home.el, [300, 200], [120, 205]);
    home.el
      .querySelector('article[data-module="tv"] a.card-link')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    expect(go).not.toHaveBeenCalled();
  });

  it('a vertical swipe, a short one and one past the last card change nothing', async () => {
    const home = await kit.open();
    swipe(home.el, [200, 100], [190, 400]);
    swipe(home.el, [200, 100], [204, 100]);
    swipe(home.el, [100, 200], [300, 200]);
    await home.settled();
    expect(home.current()).toBe('tv');
  });

  it('only the current card can be reached', async () => {
    const home = await kit.open();
    const reach = Array.from(home.el.querySelectorAll('article.card')).filter(
      (card) => !card.hasAttribute('inert'),
    );
    expect(reach.map((card) => card.getAttribute('data-module'))).toEqual(['tv']);
  });

  it('a tap on the edge of the next card brings it', async () => {
    const home = await kit.open();
    home.el.querySelector<HTMLElement>('li.slot:nth-child(2)')!.click();
    await home.settled();
    expect(home.current()).toBe('training');
  });

  it('the arrows change the card, by key and by button, and stop at the ends', async () => {
    const home = await kit.open();
    const key = async (name: string, init: KeyboardEventInit = {}) => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: name, bubbles: true, ...init }),
      );
      await home.settled();
    };
    await key('ArrowLeft');
    expect(home.current()).toBe('tv');
    await key('ArrowRight');
    expect(home.current()).toBe('training');
    await key('ArrowRight', { altKey: true });
    expect(home.current()).toBe('training');
    const arrow = (name: string) =>
      home.el.querySelector<HTMLButtonElement>(`app-home-deck .arrow.${name}`);
    arrow('next')!.click();
    await home.settled();
    expect(home.current()).toBe('shopping');
    await home.tap('pc');
    expect(arrow('next')).toBeNull();
    expect(arrow('previous')).not.toBeNull();
  });

  it('a key pressed on the open button takes the focus to the new card', async () => {
    const home = await kit.open();
    document.body.append(home.el);
    const open = () => home.el.querySelector<HTMLElement>('article.current a.card-link')!;
    open().focus();
    open().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await home.settled();
    expect(home.current()).toBe('training');
    expect(document.activeElement).toBe(open());
    home.el.remove();
  });

  it('tells a screen reader which card came', async () => {
    const home = await kit.open();
    await home.tap('training');
    expect(home.el.querySelector('.said')?.textContent?.trim()).toBe('Treino, 2 de 5');
  });

  it('hiding the current module brings the next one', async () => {
    const home = await kit.open();
    await home.tap('shopping');
    TestBed.inject(ModulePrefs).setEnabled('shopping', false);
    await home.settled();
    expect(home.current()).toBe('videos');
    await home.tap('pc');
    TestBed.inject(ModulePrefs).setEnabled('pc', false);
    await home.settled();
    expect(home.current()).toBe('videos');
  });

  it('no module: the empty state', async () => {
    saveModules(() => false);
    const home = await kit.open();
    expect(home.el.querySelector('.empty')?.textContent).toContain('Nenhum Módulo na Início');
    expect(home.el.querySelector('app-home-deck, app-home-module-bar, button.edit')).toBeNull();
    home.el.querySelector<HTMLButtonElement>('.empty-action')!.click();
    await home.settled();
    expect(home.el.querySelector('dialog')?.hasAttribute('open')).toBe(true);
  });

  it('one module: no neighbour', async () => {
    saveModules((id) => id === 'tv');
    const home = await kit.open();
    expect(home.cards()).toEqual(['tv']);
    expect(home.el.querySelector('.deck.single')).not.toBeNull();
    expect(home.el.querySelector('.arrow')).toBeNull();
    expect(home.el.querySelector('.hint-text')).toBeNull();
    swipe(home.el, [300, 200], [60, 200]);
    await home.settled();
    expect(home.current()).toBe('tv');
  });

  it('a guest sees only what was given', async () => {
    kit.signIn('guest', ['module:training', 'module:shopping']);
    const home = await kit.open();
    expect(home.cards()).toEqual(['training', 'shopping']);
    expect(home.order()).toEqual(['training', 'shopping']);
  });

  it('a module in Em Breve has no open button', async () => {
    TestBed.inject(ModulePrefs).soonVisible.set(['health']);
    const home = await kit.open();
    await home.tap('health');
    const card = home.el.querySelector('article.current')!;
    expect(card.textContent).toContain('Em Breve');
    expect(card.querySelector('a, button')).toBeNull();
  });

  it('opens on the card used last on this device, and on the first when it is gone', async () => {
    const first = await kit.open();
    await first.tap('shopping');
    first.fixture.destroy();
    const second = await kit.open();
    expect(second.current()).toBe('shopping');
    second.fixture.destroy();
    TestBed.inject(ModulePrefs).setEnabled('shopping', false);
    expect((await kit.open()).current()).toBe('tv');
  });

  it('shows the connect card first until somebody uses another card', async () => {
    kit.setPc(false);
    const home = await kit.open();
    expect(home.current()).toBe('connect-pc');
    expect(home.el.querySelector('article.current a.card-link')?.textContent?.trim()).toBe(
      'Abrir Guia',
    );
    await home.tap('tv');
    home.fixture.destroy();
    expect((await kit.open()).current()).toBe('tv');
  });

  it('says the state of the TV and of the PC only when the app knows it', async () => {
    const home = await kit.open();
    const state = (id: string) =>
      home.el.querySelector(`article[data-module="${id}"] .state`)?.textContent?.trim();
    const dot = (id: string) => home.icon(id).querySelector('.dot') !== null;
    expect(home.el.querySelector('article .state')).toBeNull();
    expect(home.el.querySelector('app-home-module-bar .dot')).toBeNull();

    kit.status.set({
      ...kit.status(),
      agent: 'online',
      pcs: { online: 1, total: 1 },
      tvs: { online: 0, total: 1 },
    });
    await home.settled();
    expect(state('pc')).toBe('1 computador conectado');
    expect(dot('pc')).toBe(true);
    expect(home.icon('pc').getAttribute('aria-label')).toBe('PC: 1 computador conectado');
    // Nobody said the TV is off: the count alone does not prove it.
    expect(state('tv')).toBeUndefined();

    kit.status.set({
      ...kit.status(),
      agent: 'offline',
      pcs: { online: 0, total: 1 },
      tvs: { online: 0, total: 1 },
    });
    await home.settled();
    expect(state('tv')).toBe('Nenhuma TV conectada');
    expect(state('pc')).toBe('Nenhum computador conectado');
    expect(dot('tv')).toBe(false);
    for (const id of ['training', 'shopping', 'videos']) expect(state(id), id).toBeUndefined();
  });

  it('keeps the line of the state in every card, empty when there is nothing to say', async () => {
    TestBed.inject(ModulePrefs).soonVisible.set(['health']);
    const home = await kit.open();
    const lines = () =>
      Object.fromEntries(
        Array.from(home.el.querySelectorAll('article.card')).map((card) => [
          card.getAttribute('data-module'),
          card.querySelector('h3 ~ .says')?.textContent?.trim(),
        ]),
      );
    const empty = { tv: '', training: '', shopping: '', videos: '', pc: '', health: '' };
    expect(lines()).toEqual(empty);
    kit.status.set({ ...kit.status(), agent: 'online', tvs: { online: 1, total: 1 } });
    await home.settled();
    expect(lines()).toEqual({ ...empty, tv: '1 TV conectada' });
  });

  it('keeps one place for the controls of each module, and draws nothing there today', async () => {
    const home = await kit.open();
    expect(home.el.querySelector('article .controls')).toBeNull();
    home.fixture.destroy();
    Object.assign(TestBed.inject(HOME_CARD_CONTROLS), { tv: FakeControls });
    const next = await kit.open();
    expect(next.el.querySelectorAll('article .controls')).toHaveLength(1);
    expect(next.el.querySelector('article[data-module="tv"] .controls button')).not.toBeNull();
  });
});
