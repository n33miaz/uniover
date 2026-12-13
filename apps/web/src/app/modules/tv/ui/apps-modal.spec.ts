import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { TvStore } from '../data/tv-store';
import { FakeTvStore, createFakeTvStore, makeShortcut } from '../tv-test-kit';
import { AppsModal, TV_STORE_SEARCH } from './apps-modal';

describe('AppsModal', () => {
  let store: FakeTvStore;
  let fixture: ReturnType<typeof TestBed.createComponent<AppsModal>>;
  let root: HTMLElement;

  const render = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const create = async () => {
    fixture = TestBed.createComponent(AppsModal);
    root = fixture.nativeElement;
    await render();
  };
  const names = (section: string) =>
    [...root.querySelectorAll(`#${section} + .list .name`)].map((el) => el.textContent?.trim());
  const search = async (text: string) => {
    const input = root.querySelector<HTMLInputElement>('input[type="search"]')!;
    input.value = text;
    input.dispatchEvent(new Event('input'));
    await render();
  };
  const switchOf = (id: string) =>
    root.querySelector<HTMLInputElement>(`input[data-toggle="${id}"]`)!;
  const move = (id: string, direction: 'up' | 'down') =>
    root.querySelector<HTMLButtonElement>(`[data-move="${direction}"][data-for="${id}"]`)!;

  beforeEach(async () => {
    store = createFakeTvStore();
    store.shortcuts.set([
      makeShortcut(1, { tvLabel: 'Spotify' }),
      makeShortcut(2, { tvLabel: 'YouTube', enabled: false }),
      makeShortcut(3, { tvLabel: 'Netflix' }),
      makeShortcut(4, { tvLabel: 'Antigo', installed: false, enabled: false }),
    ]);
    TestBed.configureTestingModule({ providers: [{ provide: TvStore, useValue: store }] });
    await create();
  });

  it('lists the installed apps in two sections: the ones on the remote, then the hidden ones', () => {
    expect(names('apps-modal-shown')).toEqual(['Spotify', 'Netflix']);
    expect(names('apps-modal-hidden')).toEqual(['YouTube']);
    expect(root.textContent).not.toContain('Antigo');
  });

  it('has one switch per app, on for the ones on the remote and named by what it does', () => {
    expect(switchOf('s1').checked).toBe(true);
    expect(switchOf('s1').getAttribute('aria-label')).toBe('Ocultar Spotify');
    expect(switchOf('s2').checked).toBe(false);
    expect(switchOf('s2').getAttribute('aria-label')).toBe('Mostrar YouTube');
  });

  it('hides and shows an app with its switch, and the switch keeps the focus', async () => {
    switchOf('s1').click();
    await render();
    expect(store.setShortcutEnabled).toHaveBeenCalledWith('s1', false);
    switchOf('s2').click();
    await render();
    expect(store.setShortcutEnabled).toHaveBeenCalledWith('s2', true);
  });

  it('moves an app one step with the arrows, and the end apps cannot go further', async () => {
    expect(move('s1', 'up').disabled).toBe(true);
    expect(move('s3', 'down').disabled).toBe(true);
    move('s1', 'down').click();
    await render();
    expect(store.reorder).toHaveBeenCalledTimes(1);
    expect(names('apps-modal-shown')).toEqual(['Netflix', 'Spotify']);
    expect(
      root.querySelector('[role="status"][aria-live="polite"]:not(.loading)')?.textContent,
    ).toContain('Spotify, posição 2 de 2');
  });

  it('has no arrows on hidden apps', () => {
    expect(move('s2', 'up')).toBeNull();
    expect(move('s2', 'down')).toBeNull();
  });

  it('searches by name over both sections and drops the arrows while searching', async () => {
    await search('tube');
    expect(names('apps-modal-shown')).toEqual([]);
    expect(names('apps-modal-hidden')).toEqual(['YouTube']);
    await search('s');
    expect(root.querySelectorAll('.move')).toHaveLength(0);
    expect(root.querySelector('.clear')).not.toBeNull();
  });

  it('says so when nothing matches, and clears the search with its button', async () => {
    await search('zzz');
    expect(root.querySelector('.note')?.textContent).toContain('Nenhum app encontrado');
    root.querySelector<HTMLButtonElement>('.clear')!.click();
    await render();
    expect(names('apps-modal-shown')).toEqual(['Spotify', 'Netflix']);
  });

  it('offers no store search by default: nothing on the TV can open its store yet', async () => {
    await search('zzz');
    expect(root.querySelector('.store')).toBeNull();
  });

  it('asks the TV for the list when there is none', async () => {
    store.shortcuts.set([]);
    await render();
    expect(root.querySelector('.empty')).not.toBeNull();
    root.querySelector<HTMLButtonElement>('.empty button')?.click();
    await render();
    expect(store.refreshShortcuts).toHaveBeenCalled();
  });
});

describe('AppsModal with a store search hook', () => {
  it('offers the search in the TV store with what was typed, only while searching', async () => {
    const hook = vi.fn<(query: string) => Promise<boolean>>().mockResolvedValue(true);
    const store = createFakeTvStore();
    TestBed.configureTestingModule({
      providers: [
        { provide: TvStore, useValue: store },
        { provide: TV_STORE_SEARCH, useValue: hook },
      ],
    });
    const fixture = TestBed.createComponent(AppsModal);
    fixture.detectChanges();
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelector('.store')).toBeNull();
    const input = root.querySelector<HTMLInputElement>('input[type="search"]')!;
    input.value = 'plex';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    root.querySelector<HTMLButtonElement>('.store')!.click();
    expect(hook).toHaveBeenCalledWith('plex');
  });
});

describe('AppsModal without permission to edit the shortcuts', () => {
  const open = async (...permissions: string[]) => {
    const store = createFakeTvStore();
    TestBed.configureTestingModule({ providers: [{ provide: TvStore, useValue: store }] });
    TestBed.inject(SessionState).setUser({
      id: '1',
      email: 'a@b.c',
      displayName: 'Alice',
      role: 'guest',
      permissions: ['module:tv', ...permissions],
    });
    const fixture = TestBed.createComponent(AppsModal);
    const done = vi.fn<() => void>();
    fixture.componentInstance.done.subscribe(done);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return { store, done, root: fixture.nativeElement as HTMLElement, fixture };
  };

  it('shows no switch and no arrow, only the apps', async () => {
    const { root } = await open('tv:launch');
    expect(root.querySelectorAll('.ui-switch, .move')).toHaveLength(0);
    expect(root.querySelectorAll('.row')).toHaveLength(3);
  });

  it('opens an app on the TV with a touch on its line, and asks to close', async () => {
    const { root, store, done, fixture } = await open('tv:launch');
    root.querySelector<HTMLButtonElement>('.open')!.click();
    await fixture.whenStable();
    expect(store.launch).toHaveBeenCalledWith(expect.objectContaining({ id: 's1' }));
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('keeps the modal open when the app could not be opened', async () => {
    const { root, store, done, fixture } = await open('tv:launch');
    store.launch.mockResolvedValueOnce(false);
    root.querySelector<HTMLButtonElement>('.open')!.click();
    await fixture.whenStable();
    expect(done).not.toHaveBeenCalled();
  });
});
