import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AddPc, PHONE_PC } from '../data/tv-add-api';
import { AddStep, TvAddFlowState } from '../data/tv-add-flow';
import { TvAddWay } from './tv-add-way';

const PHONE: AddPc = { slug: PHONE_PC, name: 'phone', online: true };
const HOME: AddPc = { slug: 'home', name: 'home-pc', online: true };
const DESK: AddPc = { slug: 'desk', name: 'desk-pc', online: true };
const TAKEN = 'Este PC já controla uma TV.';
const NO_TV = 'Este PC não tem uma TV no UniOver.';

describe('TvAddWay', () => {
  let states: Record<string, 'ready' | 'off' | 'taken' | 'no-tv'>;
  let blocked: Set<string>;
  let flow: ReturnType<typeof fakeFlow>;
  let fixture: ReturnType<typeof TestBed.createComponent<TvAddWay>>;
  let root: HTMLElement;

  const fakeFlow = () => ({
    pcs: signal<AddPc[] | null>([PHONE, HOME, DESK]),
    pc: signal<AddPc | null>(HOME),
    step: signal<AddStep>('scan'),
    pcState: (pc: AddPc) => states[pc.slug] ?? 'ready',
    pcChoosable: (pc: AddPc) => !blocked.has(pc.slug),
    use: vi.fn().mockResolvedValue(undefined),
  });

  const render = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
  };
  const who = () => root.querySelector<HTMLButtonElement>('button.who');
  const menu = () => root.querySelector<HTMLElement>('[role="menu"]');
  const items = () => [...root.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
  const way = (name: string) => items().find((item) => item.textContent?.includes(name))!;
  const retry = () => root.querySelector<HTMLButtonElement>('[role="menuitem"]:is(button)');
  const open = async () => {
    who()!.click();
    await render();
  };
  const press = async (target: HTMLElement, key: string) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    const outside = vi.fn();
    document.body.addEventListener('keydown', outside);
    target.dispatchEvent(event);
    document.body.removeEventListener('keydown', outside);
    await render();
    return { event, reachedOutside: outside.mock.calls.length > 0 };
  };
  const focusOut = async (to: EventTarget | null) => {
    items()[0].dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: to }));
    await render();
  };

  beforeEach(async () => {
    states = {};
    blocked = new Set();
    flow = fakeFlow();
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: TvAddFlowState, useValue: flow }],
    });
    fixture = TestBed.createComponent(TvAddWay);
    root = fixture.nativeElement;
    document.body.appendChild(root);
    await render();
  });

  afterEach(() => root.remove());

  it.each([
    ['not read yet', null],
    ['empty', []],
  ])('shows no control when the list is %s', async (_, pcs) => {
    flow.pcs.set(pcs);
    await render();
    expect(who()).toBeNull();
  });

  it('names the control generically while no way is in use', async () => {
    flow.pc.set(null);
    await render();
    expect(who()!.textContent?.trim()).toBe('Aparelhos');
  });

  it('closes on a second tap on the control', async () => {
    await open();
    expect(menu()).not.toBeNull();
    await open();
    expect(menu()).toBeNull();
    expect(who()!.getAttribute('aria-expanded')).toBe('false');
  });

  it.each([
    ['none is in use', null],
    ['the one in use left the list', { slug: 'gone', name: 'gone', online: true }],
  ])('focuses the first way when %s', async (_, pc) => {
    flow.pc.set(pc);
    await render();
    await open();
    expect(document.activeElement).toBe(items()[0]);
  });

  it.each<[string, 'taken' | 'no-tv' | 'off', Partial<AddPc>, boolean, string | null]>([
    ['a taken PC that is on', 'taken', {}, true, TAKEN],
    ['a taken own PC that is off', 'taken', { online: false }, true, null],
    ['a taken shared PC that is off', 'taken', { online: false, shared: true }, true, TAKEN],
    ['a taken PC that can still be chosen', 'taken', {}, false, null],
    ['a PC with no TV', 'no-tv', {}, true, NO_TV],
    ['a PC that is only off', 'off', { online: false }, true, null],
  ])('gives the reason for %s', async (_, state, patch, unusable, reason) => {
    states = { desk: state };
    if (unusable) blocked.add('desk');
    flow.pcs.set([{ ...DESK, ...patch }]);
    await render();
    await open();
    const text = way('desk-pc').textContent!;
    expect(text.includes(TAKEN)).toBe(reason === TAKEN);
    expect(text.includes(NO_TV)).toBe(reason === NO_TV);
  });

  it('uses a way that can be chosen, then closes back to the control', async () => {
    await open();
    way('desk-pc').click();
    await render();
    expect(flow.use).toHaveBeenCalledExactlyOnceWith(DESK);
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(who());
  });

  it('stays open and uses nothing on a way that cannot be chosen', async () => {
    blocked.add('desk');
    await open();
    way('desk-pc').click();
    await render();
    expect(flow.use).not.toHaveBeenCalled();
    expect(menu()).not.toBeNull();
  });

  it.each<AddStep>(['scan', 'found'])(
    'offers a new search only when TVs were found: %s',
    async (step) => {
      flow.step.set(step);
      await render();
      await open();
      expect(retry() !== null).toBe(step === 'found');
    },
  );

  it('does not search again when no way is in use', async () => {
    flow.step.set('found');
    flow.pc.set(null);
    await render();
    await open();
    retry()!.click();
    await render();
    expect(flow.use).not.toHaveBeenCalled();
    expect(menu()).not.toBeNull();
  });

  it('wraps from the first item to the last and back with the arrows', async () => {
    await open();
    const [first] = items();
    const last = items().at(-1)!;
    first.focus();
    await press(first, 'ArrowUp');
    expect(document.activeElement).toBe(last);
    await press(last, 'ArrowDown');
    expect(document.activeElement).toBe(first);
  });

  it.each(['ArrowDown', 'ArrowUp', 'Home', 'End', 'Escape'])(
    'keeps %s from what is around the control',
    async (key) => {
      await open();
      const { event, reachedOutside } = await press(items()[1], key);
      expect(event.defaultPrevented).toBe(true);
      expect(reachedOutside).toBe(false);
    },
  );

  it.each(['Tab', 'Enter', ' ', 'a'])('leaves the key "%s" alone', async (key) => {
    await open();
    const { event, reachedOutside } = await press(items()[1], key);
    expect(event.defaultPrevented).toBe(false);
    expect(reachedOutside).toBe(true);
    expect(menu()).not.toBeNull();
  });

  it('closes when the focus goes out of the control', async () => {
    await open();
    await focusOut(document.body);
    expect(menu()).toBeNull();
  });

  it('stays open while the focus moves inside, or goes nowhere', async () => {
    await open();
    await focusOut(items()[1]);
    expect(menu()).not.toBeNull();
    await focusOut(null);
    expect(menu()).not.toBeNull();
  });
});
