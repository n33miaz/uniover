import { Component, Type, input } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { ModulePrefs } from '../../core/modules/module-prefs';
import { PrefersReducedMotion } from '../../shared/ui/prefers-reduced-motion';
import { GIVEN_CARD_CONTROLS, HOME_CARD_CONTROLS } from './home-card-controls';
import { homeKit, pointer, saveModules } from './home-page-test-kit';

@Component({ template: '<button type="button">+</button>' })
class FakeControls {}

@Component({ template: '<a href="/x">+</a>' })
class FakeLink {}

@Component({
  template: `<b>{{ current() }}</b>
    <dialog open><input /></dialog>`,
})
class FakeFollower {
  readonly current = input(false);
}

@Component({
  template: `<input /><textarea></textarea
    ><select></select>
    <div contenteditable="true"><b></b></div>`,
})
class FakeFields {}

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

  describe('the way of a card', () => {
    interface Played {
      on: Element;
      frames: Keyframe[];
    }
    let played: Played[];
    const animate = HTMLElement.prototype.animate;
    beforeEach(() => {
      played = [];
      HTMLElement.prototype.animate = function (this: HTMLElement, frames: Keyframe[]) {
        played.push({ on: this, frames });
        return { cancel: () => undefined } as unknown as Animation;
      } as typeof animate;
      vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(300);
    });
    afterEach(() => {
      HTMLElement.prototype.animate = animate;
      vi.restoreAllMocks();
    });
    const drag = (el: HTMLElement, to: number) => {
      const track = el.querySelector<HTMLElement>('app-home-deck .track')!;
      track.dispatchEvent(pointer('pointerdown', 300, 200));
      track.dispatchEvent(pointer('pointermove', to, 200));
      return track;
    };
    const slot = (el: HTMLElement, id: string) =>
      el.querySelector<HTMLElement>(`li.slot[data-card="${id}"]`)!;
    const icon = (el: HTMLElement, id: string) =>
      slot(el, id).querySelector<HTMLElement>('.ico')!;

    it('follows the finger: one card shrinks and fades as the next one grows', async () => {
      const home = await kit.open();
      const track = drag(home.el, 150);
      expect(track.style.translate).toBe('-150px');
      for (const id of ['tv', 'training']) {
        expect([slot(home.el, id).style.scale, slot(home.el, id).style.opacity], id).toEqual([
          '0.95',
          '0.775',
        ]);
      }
      expect(icon(home.el, 'tv').style.translate).toBe('-23px');
      expect(icon(home.el, 'training').style.rotate).toBe('3.5deg');
      track.dispatchEvent(pointer('pointerup', 150, 200));
      await home.settled();
      expect(home.current()).toBe('training');
      for (const id of ['tv', 'training']) {
        expect(slot(home.el, id).getAttribute('style') ?? '', id).toBe('');
        expect(icon(home.el, id).getAttribute('style') ?? '', id).toBe('');
      }
      expect(track.classList).not.toContain('held');
    });

    it('slides with the deck, and only the cards that come or go', async () => {
      const home = await kit.open();
      const track = home.el.querySelector<HTMLElement>('app-home-deck .track')!;
      // The track was one card to the right before the new card is drawn.
      vi.spyOn(track, 'getBoundingClientRect')
        .mockReturnValueOnce({ left: 300 } as DOMRect)
        .mockReturnValue({ left: 0 } as DOMRect);
      await home.tap('training');
      const moved = played.filter(({ on }) => on.matches('.slot'));
      expect(moved.map(({ on }) => on.getAttribute('data-card'))).toEqual(['tv', 'training']);
      expect(moved[1].frames).toEqual([
        { offset: 0, scale: '0.9', opacity: '0.55' },
        { offset: 1, scale: '1', opacity: '1' },
      ]);
    });

    it('with reduced motion goes under the finger, and nothing else changes', async () => {
      TestBed.inject(PrefersReducedMotion).reduced.set(true);
      const home = await kit.open();
      const track = drag(home.el, 150);
      expect(track.style.translate).toBe('-150px');
      expect(slot(home.el, 'tv').getAttribute('style') ?? '').toBe('');
      expect(icon(home.el, 'tv').getAttribute('style') ?? '').toBe('');
      track.dispatchEvent(pointer('pointerup', 150, 200));
      await home.settled();
      expect(home.current()).toBe('training');
      expect(played).toEqual([]);
    });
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

  it('gives the focus to the new card when the focused one goes away by itself', async () => {
    const home = await kit.open();
    document.body.append(home.el);
    await home.tap('shopping');
    home.el.querySelector<HTMLAnchorElement>('article.current a.card-link')!.focus();
    kit.signIn('guest', ['module:tv', 'module:training']);
    await home.settled();
    expect(home.cards()).not.toContain('shopping');
    expect(document.activeElement).toBe(home.el.querySelector('article.current a.card-link'));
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

  it('says nothing of the state in a card whose module has none', async () => {
    TestBed.inject(ModulePrefs).soonVisible.set(['health']);
    const home = await kit.open();
    const lines = () =>
      Object.fromEntries(
        Array.from(home.el.querySelectorAll('article.card')).map((card) => [
          card.getAttribute('data-module'),
          card.querySelector('h3 ~ .says .state')?.textContent?.trim() ?? '',
        ]),
      );
    const empty = { tv: '', training: '', shopping: '', videos: '', pc: '', health: '' };
    expect(lines()).toEqual(empty);
    kit.status.set({ ...kit.status(), agent: 'online', tvs: { online: 1, total: 1 } });
    await home.settled();
    expect(lines()).toEqual({ ...empty, tv: '1 TV conectada' });
  });

  describe('the controls of a module', () => {
    const give = (controls: Record<string, () => Promise<Type<unknown>>>) =>
      Object.assign(TestBed.inject(HOME_CARD_CONTROLS), { pc: undefined, ...controls });
    const controls = (el: HTMLElement, id: string) =>
      el.querySelector<HTMLElement>(`article[data-module="${id}"] .controls`);

    it('come only with the card that is the current one, and are asked for once', async () => {
      const load = vi.fn(() => Promise.resolve(FakeControls));
      give({ training: load });
      const home = await kit.open();
      const card = home.el.querySelector('article[data-module="training"]')!;
      // The neighbour shows its edge: it already has the shape it will have.
      expect(card.classList).toContain('with-controls');
      expect(load).not.toHaveBeenCalled();
      await home.tap('training');
      await home.settled();
      expect(load).toHaveBeenCalledTimes(1);
      expect(controls(home.el, 'training')?.querySelector('button')).not.toBeNull();
      await home.tap('tv');
      await home.tap('training');
      await home.settled();
      expect(load).toHaveBeenCalledTimes(1);
      expect(controls(home.el, 'tv')).toBeNull();
    });

    it('keep one place in the card of each module that has them, with only the name at the top', async () => {
      const load = () => Promise.resolve(FakeFollower);
      const given = ['tv', 'training', 'shopping'];
      give(Object.fromEntries(given.map((id) => [id, load])));
      const home = await kit.open();
      kit.status.set({ ...kit.status(), agent: 'online', tvs: { online: 1, total: 1 } });
      await home.settled();
      const cards = Array.from(home.el.querySelectorAll('article:has(.controls)'));
      expect(cards.map((card) => card.getAttribute('data-module'))).toEqual(given);
      for (const card of cards) {
        expect(card.classList).toContain('name-only');
        expect(card.querySelectorAll('.controls')).toHaveLength(1);
        expect(card.querySelector('.state, .about')).toBeNull();
      }
      expect(controls(home.el, 'training')?.childElementCount).toBe(0);
      await home.tap('training');
      await home.settled();
      expect(controls(home.el, 'training')?.querySelector('b')?.textContent).toBe('true');
      expect(controls(home.el, 'tv')?.querySelector('b')?.textContent).toBe('false');
    });

    it('of another module are given by the app, beside the ones of the home', () => {
      const load = () => Promise.resolve(FakeControls);
      TestBed.resetTestingModule().configureTestingModule({
        providers: [{ provide: GIVEN_CARD_CONTROLS, useValue: { tv: load } }],
      });
      expect(TestBed.inject(HOME_CARD_CONTROLS)).toEqual({ pc: expect.any(Function), tv: load });
    });

    it('that ask for it are told whether their card is the current one', async () => {
      give({ tv: () => Promise.resolve(FakeFollower) });
      const home = await kit.open();
      await home.settled();
      const told = () => controls(home.el, 'tv')?.querySelector('b')?.textContent;
      expect(told()).toBe('true');
      await home.tap('training');
      expect(told()).toBe('false');
      await home.tap('tv');
      expect(told()).toBe('true');
    });

    it('that name the TV and its state leave the count of the home out of the card', async () => {
      give({ tv: () => Promise.resolve(FakeControls) });
      const home = await kit.open();
      kit.status.set({ ...kit.status(), agent: 'online', tvs: { online: 1, total: 1 } });
      await home.settled();
      expect(home.el.querySelector('article[data-module="tv"] .state')).toBeNull();
      expect(home.icon('tv').getAttribute('aria-label')).toBe('TV: 1 TV conectada');
    });

    it('keep the arrows and the finger of a window they open', async () => {
      give({ tv: () => Promise.resolve(FakeFollower) });
      const home = await kit.open();
      await home.settled();
      const field = controls(home.el, 'tv')!.querySelector('input')!;
      document.body.append(home.el);
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      field.dispatchEvent(pointer('pointerdown', 300, 200));
      field.dispatchEvent(pointer('pointermove', 100, 200));
      field.dispatchEvent(pointer('pointerup', 100, 200));
      await home.settled();
      expect(home.current()).toBe('tv');
      home.el.remove();
    });

    it('keep the arrows and the finger of their text fields', async () => {
      give({ tv: () => Promise.resolve(FakeFields) });
      const home = await kit.open();
      await home.settled();
      document.body.append(home.el);
      for (const selector of ['input', 'textarea', 'select', 'b']) {
        const field = controls(home.el, 'tv')!.querySelector(selector)!;
        const arrow = new KeyboardEvent('keydown', {
          key: 'ArrowRight',
          bubbles: true,
          cancelable: true,
        });
        field.dispatchEvent(arrow);
        field.dispatchEvent(pointer('pointerdown', 300, 200));
        field.dispatchEvent(pointer('pointermove', 100, 200));
        field.dispatchEvent(pointer('pointerup', 100, 200));
        await home.settled();
        expect([selector, arrow.defaultPrevented, home.current()]).toEqual([selector, false, 'tv']);
      }
      home.el.remove();
    });

    it('that do not load leave the card as one without controls', async () => {
      give({ tv: () => Promise.reject(new Error('gone')) });
      const home = await kit.open();
      await home.settled();
      const card = home.el.querySelector('article[data-module="tv"]')!;
      expect(card.classList).not.toContain('with-controls');
      expect(controls(home.el, 'tv')).toBeNull();
      expect(card.querySelector('a.card-link')?.textContent?.trim()).toBe('Abrir TV');
    });

    it('take a tap without opening the module or changing the card', async () => {
      give({ tv: () => Promise.resolve(FakeControls) });
      const home = await kit.open();
      await home.settled();
      const go = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
      controls(home.el, 'tv')!.querySelector('button')!.click();
      controls(home.el, 'tv')!.click();
      await home.settled();
      expect(go).not.toHaveBeenCalled();
      expect(home.current()).toBe('tv');
    });

    it('are not pressed by a swipe that starts and ends on them', async () => {
      give({ tv: () => Promise.resolve(FakeControls) });
      const home = await kit.open();
      await home.settled();
      const button = controls(home.el, 'tv')!.querySelector('button')!;
      const pressed = vi.fn();
      button.addEventListener('click', pressed);
      button.dispatchEvent(pointer('pointerdown', 300, 200));
      button.dispatchEvent(pointer('pointermove', 120, 205));
      button.dispatchEvent(pointer('pointerup', 120, 205));
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
      await home.settled();
      expect(pressed).not.toHaveBeenCalled();
      expect(home.current()).toBe('training');
    });

    it('are not shown by a module in Em Breve', async () => {
      TestBed.inject(ModulePrefs).soonVisible.set(['health']);
      const load = vi.fn(() => Promise.resolve(FakeControls));
      give({ health: load });
      const home = await kit.open();
      await home.tap('health');
      await home.settled();
      expect(load).not.toHaveBeenCalled();
      expect(home.el.querySelector('article.current.with-controls')).toBeNull();
    });

    it('do not keep the focus from going to the open button of the next card', async () => {
      give({ tv: () => Promise.resolve(FakeControls), training: () => Promise.resolve(FakeLink) });
      const home = await kit.open();
      document.body.append(home.el);
      await home.tap('training');
      await home.settled();
      await home.tap('tv');
      await home.settled();
      const button = controls(home.el, 'tv')!.querySelector('button')!;
      button.focus();
      button.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      await home.settled();
      expect(home.current()).toBe('training');
      expect(document.activeElement?.classList).toContain('card-link');
      home.el.remove();
    });
  });

  it('a card without controls says what its module is for', async () => {
    Object.assign(TestBed.inject(HOME_CARD_CONTROLS), {
      tv: () => Promise.resolve(FakeControls),
    });
    const home = await kit.open();
    const about = (id: string) =>
      home.el.querySelector(`article[data-module="${id}"] .about`)?.textContent?.trim();
    expect(about('shopping')).toBe('Lista da casa e mercado');
    expect(about('tv')).toBeUndefined();
  });
});
