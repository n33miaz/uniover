import { TestBed } from '@angular/core/testing';
import { ModulePrefs, modulePrefsStorageKey } from '../../core/modules/module-prefs';
import { HOLD_MS } from './home-module-bar';
import { ACCOUNT, homeKit, pointer } from './home-page-test-kit';

/** jsdom has no layout: each item of the bar is 50 px wide, in the order of the document, and they all fit. */
function layOutBar() {
  const place = (element: HTMLElement) =>
    Array.from(element.parentElement?.children ?? []).indexOf(element);
  vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return place(this) * 50;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(50);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 900, 60));
  vi.spyOn(Element.prototype, 'scrollLeft', 'get').mockReturnValue(0);
  vi.spyOn(Element.prototype, 'scrollLeft', 'set').mockReturnValue(undefined);
}

describe('HomePage: the order of the modules', () => {
  let kit: ReturnType<typeof homeKit>;

  beforeEach(() => {
    localStorage.clear();
    layOutBar();
    kit = homeKit();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  const WORKING = ['tv', 'training', 'shopping', 'videos', 'pc'];
  type Home = Awaited<ReturnType<typeof kit.open>>;
  const held = () => new Promise((done) => setTimeout(done, HOLD_MS + 30));
  const saved = () =>
    (
      JSON.parse(localStorage.getItem(modulePrefsStorageKey(ACCOUNT)) ?? '[]') as { id: string }[]
    ).map((item) => item.id);

  async function drag(home: Home, id: string, from: number, ...to: number[]) {
    home.icon(id).dispatchEvent(pointer('pointerdown', from));
    await held();
    for (const x of to) {
      home.icon(id).dispatchEvent(pointer('pointermove', x));
      await home.settled();
    }
  }
  const release = async (home: Home, id: string, x: number, type = 'pointerup') => {
    home.icon(id).dispatchEvent(pointer(type, x));
    await home.settled();
  };

  it('the hint about holding an icon leaves once the person has an order of their own', async () => {
    const home = await kit.open();
    const hint = () => home.el.querySelector('.hint-text');
    expect(hint()?.textContent).toContain('Segure um ícone para mover');
    await drag(home, 'tv', 25, 60, 130);
    await release(home, 'tv', 130);
    expect(hint()).toBeNull();
    expect(home.el.querySelector('.hint button.edit')).not.toBeNull();
  });

  it('holding and dragging an icon changes the order, and it is there after reloading', async () => {
    const home = await kit.open();
    await drag(home, 'tv', 25, 60, 130);
    // The neighbours made room; nothing is saved before the release.
    expect(home.order()).toEqual(['training', 'shopping', 'tv', 'videos', 'pc']);
    expect(saved()).toEqual([]);
    await release(home, 'tv', 130);
    expect(saved().filter((id) => WORKING.includes(id))).toEqual([
      'training',
      'shopping',
      'tv',
      'videos',
      'pc',
    ]);
    expect(home.cards()).toEqual(home.order());
    expect(home.current()).toBe('tv');
    home.fixture.destroy();
    expect((await kit.open()).order()).toEqual(['training', 'shopping', 'tv', 'videos', 'pc']);
  });

  it('the released icon is already in its place when the glide ends, so it does not flash where it was', async () => {
    const home = await kit.open();
    let glide: { onfinish?: () => void; cancel: () => void } | undefined;
    const animate = vi.fn((frames: Keyframe[]) => {
      glide = { cancel: vi.fn() };
      return Object.assign(glide, { frames });
    });
    Object.assign(HTMLElement.prototype, { animate });
    try {
      await drag(home, 'tv', 25, 40);
      const held = home.el.querySelector<HTMLElement>('app-home-module-bar .held')!;
      await release(home, 'tv', 40);
      const [from, to] = animate.mock.lastCall![0];
      expect(from['translate']).not.toBe(to['translate']);
      expect(held.isConnected).toBe(true);
      expect(held.style.translate).toBe(to['translate']);
      glide!.onfinish!();
      await home.settled();
      expect(held.isConnected).toBe(false);
    } finally {
      delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
    }
  });

  it('the same by keyboard, and it is told to a screen reader', async () => {
    const home = await kit.open();
    document.body.append(home.el);
    home.icon('tv').focus();
    const shift = (key: string) =>
      home
        .icon('tv')
        .dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey: true, bubbles: true }));
    shift('ArrowRight');
    await home.settled();
    expect(home.order()).toEqual(['training', 'tv', 'shopping', 'videos', 'pc']);
    expect(saved().indexOf('training')).toBeLessThan(saved().indexOf('tv'));
    expect(document.activeElement).toBe(home.icon('tv'));
    expect(home.el.querySelector('.said')?.textContent?.trim()).toBe('TV, posição 2 de 5');
    expect(home.current()).toBe('tv');
    shift('ArrowLeft');
    shift('ArrowLeft');
    await home.settled();
    expect(home.order()).toEqual(WORKING);
    home.el.remove();
  });

  it('a release does not open the module nor bring its card', async () => {
    const home = await kit.open();
    await drag(home, 'shopping', 125);
    await release(home, 'shopping', 125);
    home.icon('shopping').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    await home.settled();
    expect(home.current()).toBe('tv');
    // The next tap works.
    home.icon('shopping').dispatchEvent(pointer('pointerdown', 125));
    home.icon('shopping').dispatchEvent(pointer('pointerup', 125));
    home.icon('shopping').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    await home.settled();
    expect(home.current()).toBe('shopping');
  });

  it('a finger that moves before the hold scrolls the bar and orders nothing', async () => {
    const home = await kit.open();
    home.icon('tv').dispatchEvent(pointer('pointerdown', 25));
    home.icon('tv').dispatchEvent(pointer('pointermove', 60));
    await held();
    home.icon('tv').dispatchEvent(pointer('pointermove', 180));
    await release(home, 'tv', 180);
    expect(home.order()).toEqual(WORKING);
  });

  it('a mouse drags without holding, and a cancelled drag returns to the order of before', async () => {
    const home = await kit.open();
    const mouse = { pointerType: 'mouse' };
    home.icon('tv').dispatchEvent(pointer('pointerdown', 25, 0, mouse));
    home.icon('tv').dispatchEvent(pointer('pointermove', 80, 0, mouse));
    await home.settled();
    expect(home.order()[0]).toBe('training');
    await release(home, 'tv', 80, 'pointercancel');
    expect(home.order()).toEqual(WORKING);
    expect(saved()).toEqual([]);
    expect(home.el.querySelector('.held')).toBeNull();
  });

  it('the icon in the hand is drawn once, over the bar, and only while it is held', async () => {
    const home = await kit.open();
    const held = () => home.el.querySelector<HTMLElement>('app-home-module-bar .held');
    const empty = () => home.el.querySelector<HTMLElement>('app-home-module-bar li.dragging');
    expect(held()).toBeNull();
    await drag(home, 'tv', 25, 60);
    expect(held()?.closest('ul')).toBeNull();
    expect(held()?.getAttribute('aria-hidden')).toBe('true');
    expect(empty()?.dataset['id']).toBe('tv');
    const before = held()!.style.translate;
    home.icon('tv').dispatchEvent(pointer('pointermove', 60, 20));
    expect(held()!.style.translate).not.toBe(before);
    await release(home, 'tv', 60);
    expect(held()).toBeNull();
    expect(empty()).toBeNull();
  });

  it('a finger that stops being captured by its icon goes on dragging', async () => {
    const home = await kit.open();
    await drag(home, 'tv', 25, 60);
    home.icon('tv').dispatchEvent(pointer('lostpointercapture', 60));
    home.icon('tv').dispatchEvent(pointer('pointermove', 130));
    await home.settled();
    expect(home.order().slice(0, 3)).toEqual(['training', 'shopping', 'tv']);
    await release(home, 'tv', 130);
  });

  it('a module that works never goes among the "Em Breve", nor before the connect card', async () => {
    kit.setPc(false);
    TestBed.inject(ModulePrefs).soonVisible.set(['health', 'network']);
    const home = await kit.open();
    const before = home.order();
    expect(before).toEqual([
      'connect-pc',
      'tv',
      'training',
      'shopping',
      'videos',
      'health',
      'network',
    ]);
    await drag(home, 'videos', 225, 340);
    await release(home, 'videos', 340);
    expect(home.order()).toEqual(before);
    await drag(home, 'tv', 75, 5);
    await release(home, 'tv', 5);
    expect(home.order()).toEqual(before);
    await drag(home, 'connect-pc', 25, 140);
    await release(home, 'connect-pc', 140);
    expect(home.order()).toEqual(before);
  });

  it('keeps the place of a hidden module', async () => {
    TestBed.inject(ModulePrefs).setEnabled('training', false);
    const home = await kit.open();
    await drag(home, 'tv', 25, 80);
    await release(home, 'tv', 80);
    expect(saved().slice(0, 3)).toEqual(['shopping', 'training', 'tv']);
  });

  it('"Ordenar" opens the sheet that orders, shows and hides', async () => {
    const home = await kit.open();
    const order = home.el.querySelector<HTMLButtonElement>('button.edit')!;
    expect(order.textContent?.trim()).toBe('Ordenar');
    order.click();
    await home.settled();
    expect(home.el.querySelectorAll('app-home-edit-sheet .show input')).toHaveLength(5);
    home.el.querySelector<HTMLButtonElement>('app-home-edit-sheet .down')!.click();
    await home.settled();
    expect(home.order()).toEqual(['training', 'tv', 'shopping', 'videos', 'pc']);
    expect(home.current()).toBe('tv');
    expect(home.el.querySelector('app-home-edit-sheet .moved')?.textContent?.trim()).toBe(
      'TV, posição 2 de 5',
    );
  });
});
