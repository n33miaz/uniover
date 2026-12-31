import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { PcArmed } from '../data/pc-armed';
import { PcInput } from '../data/pc-input';
import { PcStore } from '../data/pc-store';
import { createFakePcStore } from '../pc-test-kit';
import { PcArrowPad } from './pc-arrow-pad';
import { PC_ARROWS_OPEN_KEY, PcArrowsOpen } from './pc-arrows-open';

const HOLD_MS = 420;

describe('PcArrowPad', () => {
  beforeEach(() => {
    localStorage.removeItem(PC_ARROWS_OPEN_KEY);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  });
  afterEach(() => {
    vi.useRealTimers();
    localStorage.removeItem(PC_ARROWS_OPEN_KEY);
  });

  function setup(options: { v2?: boolean; phase?: 'ready' | 'offline' } = {}) {
    const store = createFakePcStore(options.phase ?? 'ready');
    if (options.v2) store.capabilities.set(['pc.key.v2']);
    TestBed.configureTestingModule({ providers: [{ provide: PcStore, useValue: store }] });
    const opened = TestBed.inject(PcArrowsOpen);
    opened.set('mouse', true);
    const fixture = TestBed.createComponent(PcArrowPad);
    fixture.componentRef.setInput('place', 'mouse');
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const key = (name: string) => root.querySelector<HTMLButtonElement>(`[data-key="${name}"]`)!;
    const touch = (name: string, type: 'pointerdown' | 'pointerup') =>
      key(name).dispatchEvent(new MouseEvent(type, { bubbles: true }));
    const drawn = () => root.querySelector('[data-arrow-pad]') !== null;
    return { store, opened, fixture, root, key, touch, drawn };
  }

  const NAMES = {
    UP: 'Seta para cima',
    LEFT: 'Seta para a esquerda',
    DOWN: 'Seta para baixo',
    RIGHT: 'Seta para a direita',
    ENTER: 'Enter',
    ESCAPE: 'Esc (Escape)',
    TAB: 'Tab',
  } as const;

  it.each(Object.entries(NAMES))('sends %s from the button named "%s"', async (name, label) => {
    const { store, key } = setup();
    expect(key(name).getAttribute('aria-label')).toBe(label);
    // What a keyboard or a screen reader does: a click with no finger.
    key(name).click();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.sendKey.mock.calls).toEqual([[name, []]]);
  });

  it('sends an arrow as the finger lands, once for a short touch', async () => {
    const { store, touch } = setup();
    touch('LEFT', 'pointerdown');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.sendKey.mock.calls).toEqual([['LEFT', []]]);
    touch('LEFT', 'pointerup');
    await vi.advanceTimersByTimeAsync(HOLD_MS * 4);
    expect(store.sendKey).toHaveBeenCalledOnce();
  });

  it('repeats a held arrow in batches on a PC with pc.key.v2', async () => {
    const { store, touch } = setup({ v2: true });
    touch('DOWN', 'pointerdown');
    await vi.advanceTimersByTimeAsync(HOLD_MS + 120 * 3);
    const [first, ...held] = store.sendKey.mock.calls as unknown as [
      string,
      unknown,
      { repeat: number }?,
    ][];
    expect(first).toEqual(['DOWN', []]);
    expect(held.length).toBeGreaterThan(0);
    for (const [name, , options] of held) {
      expect(name).toBe('DOWN');
      expect(options!.repeat).toBeGreaterThanOrEqual(2);
    }
    const sent = store.sendKey.mock.calls.length;
    touch('DOWN', 'pointerup');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(store.sendKey).toHaveBeenCalledTimes(sent);
  });

  it('repeats one by one on an older PC', async () => {
    const { store, touch } = setup();
    touch('UP', 'pointerdown');
    await vi.advanceTimersByTimeAsync(HOLD_MS + 140 * 3);
    expect(store.sendKey.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(store.sendKey.mock.calls.every((call) => call.length === 2 && call[0] === 'UP')).toBe(
      true,
    );
  });

  it.each([
    [true, 1],
    [false, 2],
  ])('stops piling up while the PC does not answer (batches: %s)', async (v2, most) => {
    const { store, touch } = setup({ v2 });
    store.sendKey.mockImplementation(() => new Promise(() => undefined));
    touch('RIGHT', 'pointerdown');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(TestBed.inject(PcInput).pending).toBe(most);
  });

  it('spends the armed keys on the first press', async () => {
    const { store, touch } = setup();
    const armed = TestBed.inject(PcArmed);
    armed.toggle('CTRL');
    armed.toggle('SHIFT');
    touch('RIGHT', 'pointerdown');
    touch('RIGHT', 'pointerup');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.sendKey.mock.calls).toEqual([['RIGHT', ['CTRL', 'SHIFT']]]);
    expect(armed.armed().size).toBe(0);
  });

  it.each([
    ['ENTER', false, 1],
    ['TAB', false, 1],
    ['LEFT', false, 0],
    ['LEFT', true, 1],
  ] as const)(
    'tells the typing field when %s (armed: %s) changes the text of the PC',
    (name, arm, times) => {
      const { key } = setup();
      const diverged = vi.fn();
      TestBed.inject(PcInput).onDiverge(diverged);
      if (arm) TestBed.inject(PcArmed).toggle('CTRL');
      key(name).click();
      expect(diverged.mock.calls.length >= 1).toBe(times === 1);
    },
  );

  it('is drawn with every button disabled while no PC is connected', () => {
    const { root } = setup({ phase: 'offline' });
    const buttons = [...root.querySelectorAll('button')];
    expect(buttons).toHaveLength(7);
    expect(buttons.every((button) => button.disabled)).toBe(true);
  });

  it('is not drawn while the page has no room for it, and comes back', () => {
    const { fixture, drawn, opened } = setup();
    fixture.componentRef.setInput('off', true);
    fixture.detectChanges();
    expect(drawn()).toBe(false);
    expect(opened.isOpen('mouse')).toBe(true);
    fixture.componentRef.setInput('off', false);
    fixture.detectChanges();
    expect(drawn()).toBe(true);
  });

  describe('Esc of a physical keyboard', () => {
    const esc = (target: EventTarget) =>
      target.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );

    it('closes it from anywhere on the page', () => {
      const { fixture, drawn } = setup();
      esc(document.body);
      fixture.detectChanges();
      expect(drawn()).toBe(false);
    });

    it('belongs to the sheet that is open over the page', () => {
      const { fixture, drawn } = setup();
      const sheet = document.body.appendChild(document.createElement('dialog'));
      sheet.setAttribute('open', '');
      esc(sheet);
      fixture.detectChanges();
      expect(drawn()).toBe(true);
      sheet.remove();
    });

    it('takes the focus from the pad to the key that opened it', () => {
      const { fixture, key } = setup();
      const bar = document.body.appendChild(document.createElement('app-pc-bottom-keys'));
      bar.innerHTML = '<button class="toggle"></button><button data-key="arrows"></button>';
      document.body.append(fixture.nativeElement);
      key('UP').focus();
      esc(key('UP'));
      expect(document.activeElement).toBe(bar.querySelector('[data-key="arrows"]'));
      bar.remove();
    });
  });
});
