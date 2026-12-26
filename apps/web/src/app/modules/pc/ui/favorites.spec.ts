import { TestBed } from '@angular/core/testing';
import { PcStore } from '../data/pc-store';
import { FakePcStore, createFakePcStore } from '../pc-test-kit';
import { PcFavorites } from './favorites';

describe('PcFavorites', () => {
  let store: FakePcStore;
  let fixture: ReturnType<typeof TestBed.createComponent<PcFavorites>>;
  let root: HTMLElement;

  const button = (id: string) => root.querySelector<HTMLButtonElement>(`[data-app="${id}"]`)!;
  const settle = async () => {
    for (let round = 0; round < 4; round++) await Promise.resolve();
    fixture.detectChanges();
  };
  const holdLaunch = () => {
    let finish!: () => void;
    store.launch.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve(null);
      }),
    );
    return () => finish();
  };

  beforeEach(() => {
    store = createFakePcStore();
    store.apps.set([
      { id: 'notes', label: 'Notes' },
      { id: 'mail', label: 'Mail' },
    ]);
    TestBed.configureTestingModule({ providers: [{ provide: PcStore, useValue: store }] });
    fixture = TestBed.createComponent(PcFavorites);
    fixture.detectChanges();
    root = fixture.nativeElement;
  });

  it('removes the title and the list when the PC stops offering favorites', () => {
    expect(root.querySelector('h2')).not.toBeNull();
    store.apps.set([]);
    fixture.detectChanges();
    expect(root.querySelector('h2')).toBeNull();
    expect(root.querySelector('ul')).toBeNull();
  });

  it.each([
    ['notes', 'N'],
    ['  editor', 'E'],
    ['água', 'Á'],
    ['7-Zip', '7'],
    ['🎮 Games', '🎮'],
    ['', '•'],
    ['   ', '•'],
  ])('puts the first character of %j on the badge as %s', (label, initial) => {
    store.apps.set([{ id: 'app', label }]);
    fixture.detectChanges();
    const badge = button('app').querySelector('.badge')!;
    expect(badge.textContent).toBe(initial);
    expect(badge.getAttribute('aria-hidden')).toBe('true');
  });

  it('disables every favorite and opens none while the PC cannot take commands', async () => {
    store.phase.set('offline');
    fixture.detectChanges();
    expect(button('notes').disabled).toBe(true);
    expect(button('mail').disabled).toBe(true);
    button('notes').click();
    await settle();
    expect(store.launch).not.toHaveBeenCalled();
  });

  it('disables only the favorite being opened, until the PC answers', async () => {
    const finish = holdLaunch();
    button('notes').click();
    fixture.detectChanges();
    expect(button('notes').disabled).toBe(true);
    expect(button('mail').disabled).toBe(false);
    finish();
    await settle();
    expect(button('notes').disabled).toBe(false);
  });

  it('ignores a second favorite while one is opening, and takes it afterwards', async () => {
    const finish = holdLaunch();
    button('notes').click();
    button('mail').click();
    expect(store.launch).toHaveBeenCalledExactlyOnceWith('notes');
    finish();
    await settle();
    button('mail').click();
    await settle();
    expect(store.launch).toHaveBeenCalledTimes(2);
    expect(store.launch).toHaveBeenLastCalledWith('mail');
  });
});
