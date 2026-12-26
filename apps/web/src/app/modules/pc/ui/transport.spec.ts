import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { PcStore } from '../data/pc-store';
import { FakePcStore, createFakePcStore } from '../pc-test-kit';
import { PcTransport, type TransportAction, type TransportKey } from './transport';

const ACTIONS: readonly TransportAction[] = ['previous', 'back', 'toggle', 'forward', 'next'];

describe('PcTransport', () => {
  let store: FakePcStore;
  let fixture: ReturnType<typeof TestBed.createComponent<PcTransport>>;
  let root: HTMLElement;

  const keysFor = (actions: readonly TransportAction[]) =>
    actions.map((action) => ({ action, label: `label ${action}`, press: vi.fn() }));
  const buttons = () => [...root.querySelectorAll<HTMLButtonElement>('button')];
  const button = (action: TransportAction) =>
    root.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!;
  const drawing = (action: TransportAction) =>
    button(action).querySelector('path')!.getAttribute('d');

  function mount(keys: readonly TransportKey[], playing?: boolean) {
    fixture = TestBed.createComponent(PcTransport);
    fixture.componentRef.setInput('keys', keys);
    if (playing !== undefined) fixture.componentRef.setInput('playing', playing);
    fixture.detectChanges();
    root = fixture.nativeElement;
  }

  beforeEach(() => {
    store = createFakePcStore();
    TestBed.configureTestingModule({ providers: [{ provide: PcStore, useValue: store }] });
  });

  it('draws one labelled button per key, in the order given, with toggle as the big one', () => {
    mount(keysFor(['next', 'toggle', 'previous']));

    expect(buttons().map((b) => b.getAttribute('data-action'))).toEqual([
      'next',
      'toggle',
      'previous',
    ]);
    expect(buttons().map((b) => b.getAttribute('aria-label'))).toEqual([
      'label next',
      'label toggle',
      'label previous',
    ]);
    expect(buttons().map((b) => b.classList.contains('big'))).toEqual([false, true, false]);
    expect(buttons().every((b) => b.type === 'button')).toBe(true);
  });

  it('writes 10 only on the two jump buttons', () => {
    mount(keysFor(ACTIONS));

    expect(
      ACTIONS.map((a) => button(a).querySelector('text')?.textContent?.trim() ?? null),
    ).toEqual([null, '10', null, '10', null]);
  });

  it('uses the compact row only above three keys', () => {
    mount(keysFor([]));
    expect(buttons()).toEqual([]);
    expect(root.classList.contains('five')).toBe(false);

    fixture.componentRef.setInput('keys', keysFor(ACTIONS.slice(0, 3)));
    fixture.detectChanges();
    expect(root.classList.contains('five')).toBe(false);

    fixture.componentRef.setInput('keys', keysFor(ACTIONS.slice(0, 4)));
    fixture.detectChanges();
    expect(root.classList.contains('five')).toBe(true);
  });

  it('runs only the pressed key, once per click', () => {
    const keys = keysFor(ACTIONS);
    mount(keys);

    button('forward').click();

    expect(keys.map((key) => key.press.mock.calls.length)).toEqual([0, 0, 0, 1, 0]);
  });

  it('turns off a key marked as disabled and leaves the others on', () => {
    const keys = keysFor(ACTIONS).map((key) => ({ ...key, disabled: key.action === 'back' }));
    mount(keys);

    button('back').click();

    expect(buttons().map((b) => b.disabled)).toEqual([false, true, false, false, false]);
    expect(keys[1].press).not.toHaveBeenCalled();
  });

  it('turns every key off while nothing can be sent, and back on afterwards', () => {
    const keys = keysFor(ACTIONS);
    store.phase.set('offline');
    mount(keys);

    for (const b of buttons()) b.click();
    expect(buttons().every((b) => b.disabled)).toBe(true);
    for (const key of keys) expect(key.press).not.toHaveBeenCalled();

    store.phase.set('ready');
    fixture.detectChanges();
    expect(buttons().some((b) => b.disabled)).toBe(false);
  });

  it('changes only the middle drawing to pause while playing', () => {
    mount(keysFor(ACTIONS));
    const stopped = ACTIONS.map(drawing);

    fixture.componentRef.setInput('playing', true);
    fixture.detectChanges();
    const playing = ACTIONS.map(drawing);

    expect(playing.map((d, i) => d !== stopped[i])).toEqual([false, false, true, false, false]);

    fixture.componentRef.setInput('playing', false);
    fixture.detectChanges();
    expect(ACTIONS.map(drawing)).toEqual(stopped);
  });
});
