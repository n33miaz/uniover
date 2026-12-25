import { TestBed } from '@angular/core/testing';
import type { PcPlaceRow } from '../data/pc-files-manager';
import { HOLD_MS, PcFilesList } from './files-list';

const row = (name: string, extra: Partial<PcPlaceRow> = {}): PcPlaceRow => ({
  id: name,
  name,
  kind: 'file',
  size: 3 * 1024 * 1024,
  modifiedAt: '2026-12-01T12:00:00Z',
  onPc: true,
  ...extra,
});
const ROWS = [
  row('Fotos', { kind: 'folder', size: 0 }),
  row('a.txt'),
  row('nuvem.txt', { onPc: false }),
];

describe('PcFilesList', () => {
  function setup() {
    const fixture = TestBed.createComponent(PcFilesList);
    fixture.componentRef.setInput('rows', ROWS);
    fixture.componentRef.setInput('label', 'Documentos');
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const opened: string[] = [];
    const held: string[] = [];
    fixture.componentInstance.opened.subscribe(({ name }) => opened.push(name));
    fixture.componentInstance.held.subscribe(({ name }) => held.push(name));
    const buttons = () => [...root.querySelectorAll<HTMLButtonElement>('button.ui-row')];
    const touch = (type: string, at: number, x = 0) =>
      buttons()[at].dispatchEvent(
        new PointerEvent(type, { isPrimary: true, button: 0, clientX: x, bubbles: true }),
      );
    return { fixture, root, opened, held, buttons, touch };
  }
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => vi.useRealTimers());

  it('shows the name, the size and the date, and what is only in the cloud', () => {
    const { buttons, root } = setup();
    const lines = buttons().map((button) =>
      [...button.querySelectorAll('.ui-row-text > span')].map((line) => line.textContent),
    );
    expect(lines).toEqual([
      ['Fotos', '1 de dez. de 2026'],
      ['a.txt', '3 MB · 1 de dez. de 2026'],
      ['nuvem.txt', 'Não está neste PC'],
    ]);
    expect(root.querySelector('ul')?.getAttribute('aria-label')).toBe('Documentos');
  });

  it('a tap opens, except what is not on the PC', () => {
    const { buttons, opened } = setup();
    for (const button of buttons()) button.click();
    expect(opened).toEqual(['Fotos', 'a.txt']);
    expect(buttons()[2].getAttribute('aria-disabled')).toBe('true');
  });

  it('a long press starts the selection, and the click that follows it does nothing', () => {
    const { buttons, held, opened, touch } = setup();
    touch('pointerdown', 1);
    vi.advanceTimersByTime(HOLD_MS);
    touch('pointerup', 1);
    buttons()[1].click();
    expect(held).toEqual(['a.txt']);
    expect(opened).toEqual([]);
    buttons()[1].click();
    expect(opened).toEqual(['a.txt']);
  });

  it('a finger that scrolls, or leaves early, holds nothing', () => {
    const { held, touch } = setup();
    touch('pointerdown', 1);
    touch('pointermove', 1, 30);
    vi.advanceTimersByTime(HOLD_MS);
    touch('pointerdown', 1);
    touch('pointerup', 1);
    vi.advanceTimersByTime(HOLD_MS);
    expect(held).toEqual([]);
  });

  it('the menu key of a keyboard holds too, and the next Enter still counts', () => {
    const { buttons, held, opened } = setup();
    const event = new MouseEvent('contextmenu', { cancelable: true });
    buttons()[1].dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(held).toEqual(['a.txt']);
    buttons()[1].click();
    expect(opened).toEqual(['a.txt']);
  });

  it('while selecting each row tells whether it is marked, and any can be', () => {
    const { fixture, buttons, opened } = setup();
    fixture.componentRef.setInput('selection', new Set(['a.txt']));
    fixture.detectChanges();
    expect(buttons().map((button) => button.getAttribute('aria-pressed'))).toEqual([
      'false',
      'true',
      'false',
    ]);
    buttons()[2].click();
    expect(opened).toEqual(['nuvem.txt']);
  });

  it('asks for more at its end, also with no scroll', () => {
    const { fixture, root } = setup();
    const ending = vi.fn();
    fixture.componentInstance.ending.subscribe(ending);
    expect(root.querySelector('[data-action="more"]')).toBeNull();
    fixture.componentRef.setInput('more', true);
    fixture.detectChanges();
    root.querySelector<HTMLButtonElement>('[data-action="more"]')!.click();
    expect(ending).toHaveBeenCalledOnce();
  });

  it('gives the focus to an item, or to the one now in the place of the one that left', () => {
    const { fixture, buttons } = setup();
    document.body.append(fixture.nativeElement);
    const list = fixture.componentInstance;
    expect(list.focusOn('a.txt', -1)).toBe(true);
    expect(document.activeElement).toBe(buttons()[1]);
    expect(list.focusOn('foi embora', 9)).toBe(true);
    expect(document.activeElement).toBe(buttons()[2]);
    expect(list.focusOn(null, -1)).toBe(false);
  });
});
