import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { TvStore } from '../data/tv-store';
import { TvPrefs } from '../data/tv-prefs';
import { FakeTvStore, createFakeTvStore, makeShortcut, pngIcon } from '../tv-test-kit';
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

  it('ends the hidden section with the apps without an icon, and leaves the remote and the order sent alone', async () => {
    const app = (n: number, tvLabel: string, name: string, enabled = false, icon = false) =>
      makeShortcut(n, {
        tvLabel,
        package: name,
        enabled,
        iconDataUri: icon ? pngIcon(48, 48) : null,
      });
    store.shortcuts.set([
      app(1, 'Letra', 'com.exemplo.letra', true),
      app(2, 'Plex', 'com.plexapp.android'),
      app(3, 'Netflix', 'com.netflix.ninja', true),
      app(4, 'Zebra', 'com.exemplo.zebra', false, true),
      app(5, 'Rádio', 'com.exemplo.radio'),
      app(6, 'YouTube', 'com.google.android.youtube.tv'),
    ]);
    await render();
    expect(names('apps-modal-shown')).toEqual(['Letra', 'Netflix']);
    expect(names('apps-modal-hidden')).toEqual(['Zebra', 'YouTube', 'Plex', 'Rádio']);
    const tiles = [...root.querySelectorAll('.row .fallback')];
    expect(tiles.map((tile) => tile.textContent?.trim())).toEqual(['L', 'P', 'R']);
    expect(tiles.every((tile) => tile.querySelector('svg.symbol') !== null)).toBe(true);
    move('s1', 'down').click();
    await render();
    expect(store.reorder).toHaveBeenCalledWith(['s3', 's2', 's1', 's4', 's5', 's6']);
  });

  it('lays out each row as handle, number, arrows, icon, name and switch', async () => {
    const parts = (id: string) =>
      [...root.querySelector(`[data-row="${id}"]`)!.children].map((el) =>
        el.matches('app-tv-app-icon') ? 'icon' : el.classList[0],
      );
    expect(parts('s1')).toEqual(['grip', 'pos', 'moves', 'icon', 'name', 'ui-switch']);
    expect(parts('s2')).toEqual(['icon', 'name', 'ui-switch']);
    expect(root.querySelector('[data-row="s1"]')!.textContent).not.toContain('osição');
    expect(move('s1', 'up').dataset['fx']).toBe('up');
    expect(move('s1', 'down').dataset['fx']).toBe('down');

    move('s1', 'down').click();
    await render();
    const numbers = [...root.querySelectorAll('#apps-modal-shown + .list .pos')];
    expect(names('apps-modal-shown')).toEqual(['Netflix', 'Spotify']);
    expect(numbers.map((el) => el.textContent?.trim())).toEqual(['1', '2']);
  });

  it('has one switch per app, on for the ones on the remote and named by what it does', () => {
    expect(switchOf('s1').checked).toBe(true);
    expect(switchOf('s1').getAttribute('aria-label')).toBe('Ocultar Spotify');
    expect(switchOf('s2').checked).toBe(false);
    expect(switchOf('s2').getAttribute('aria-label')).toBe('Mostrar YouTube');
  });

  it('offers the app names and the whole logo, both off, and applies them at once', async () => {
    store.shortcuts.set([makeShortcut(1, { tvLabel: 'Spotify', iconDataUri: pngIcon(96, 96) })]);
    await render();
    const prefs = TestBed.inject(TvPrefs);
    const look = (name: string) => root.querySelector<HTMLInputElement>(`[data-look="${name}"]`)!;
    const title = (name: string) =>
      root.querySelector(`#${look(name).getAttribute('aria-labelledby')}`)!.textContent?.trim();
    expect(title('names')).toBe('Mostrar o nome do app');
    expect(title('whole')).toBe('Logo inteiro, sem corte');
    expect([look('names').checked, look('whole').checked]).toEqual([false, false]);

    look('names').click();
    look('whole').click();
    await render();
    expect([prefs.showAppNames(), prefs.wholeLogo()]).toEqual([true, true]);
    expect(root.querySelector('.row app-tv-app-icon')!.classList.contains('whole')).toBe(true);
    localStorage.clear();
  });

  it('hides and shows an app with its switch, and the switch keeps the focus', async () => {
    switchOf('s1').focus();
    switchOf('s1').click();
    await render();
    expect(store.setShortcutEnabled).toHaveBeenCalledWith('s1', false);
    expect(document.activeElement).toBe(switchOf('s1'));
    switchOf('s2').focus();
    switchOf('s2').click();
    await render();
    expect(store.setShortcutEnabled).toHaveBeenCalledWith('s2', true);
    expect(document.activeElement).toBe(switchOf('s2'));
  });

  it('puts the switch back when the change was refused, instead of leaving it visually inverted', async () => {
    store.setShortcutEnabled.mockResolvedValueOnce(false);
    switchOf('s1').click();
    await render();
    expect(switchOf('s1').checked).toBe(true);
    expect(names('apps-modal-shown')).toEqual(['Spotify', 'Netflix']);
  });

  it('ignores a second switch while one is still in flight, and puts the second one back', async () => {
    let release!: (saved: boolean) => void;
    store.setShortcutEnabled.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          release = resolve;
        }),
    );
    switchOf('s1').click();
    await render();
    switchOf('s2').click();
    await render();
    expect(store.setShortcutEnabled).toHaveBeenCalledTimes(1);
    expect(switchOf('s2').checked).toBe(false);
    release(true);
    await render();
  });

  it('moves an app one step with the arrows, and the end apps cannot go further', async () => {
    expect(move('s1', 'up').getAttribute('aria-disabled')).toBe('true');
    expect(move('s3', 'down').getAttribute('aria-disabled')).toBe('true');
    move('s1', 'down').click();
    await render();
    expect(store.reorder).toHaveBeenCalledTimes(1);
    expect(names('apps-modal-shown')).toEqual(['Netflix', 'Spotify']);
    expect(
      root.querySelector('[role="status"][aria-live="polite"]:not(.loading)')?.textContent,
    ).toContain('Spotify, posição 2 de 2');
  });

  it('keeps the focus on the move button when the app reaches the end of the row', async () => {
    // O app desce para a última posição: o botão usado acaba de chegar na ponta (aria-disabled), mas segue focável.
    const down = move('s1', 'down');
    down.focus();
    down.click();
    await render();
    expect(names('apps-modal-shown')).toEqual(['Netflix', 'Spotify']);
    expect(move('s1', 'down').getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(move('s1', 'down'));
    expect(document.activeElement).not.toBe(document.body);
  });

  it('says nothing when the order could not change', async () => {
    store.reorder.mockImplementationOnce(async () => false);
    move('s1', 'down').click();
    await render();
    expect(names('apps-modal-shown')).toEqual(['Spotify', 'Netflix']);
    expect(
      root.querySelector('[role="status"][aria-live="polite"]:not(.loading)')?.textContent,
    ).toBe('');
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
    expect(root.querySelector('[data-look]')).toBeNull();
    root.querySelector<HTMLButtonElement>('.clear')!.click();
    await render();
    expect(names('apps-modal-shown')).toEqual(['Spotify', 'Netflix']);
  });

  it('reads the list of the TV every time it opens, quietly, and has no reload button', () => {
    expect(store.refreshShortcuts).toHaveBeenCalledTimes(1);
    expect(store.refreshShortcuts).toHaveBeenCalledWith({ quiet: true });
    expect(root.querySelector('.icon-btn')).toBeNull();
    expect(root.querySelector('[aria-label="Atualizar lista"]')).toBeNull();
  });

  it('never styles :hover outside a hover media query, and clears the tap highlight on its buttons', () => {
    const css = Array.from(document.querySelectorAll('style'))
      .map((style) => style.textContent ?? '')
      .filter((text) => text.includes('.grip'))
      .join('\n');
    expect(css).not.toBe('');
    // Cada regra com :hover precisa estar dentro de um bloco `@media (hover: hover)`.
    let depth = 0;
    let inHover = 0;
    const offending: string[] = [];
    for (const chunk of css.split(/([{}])/)) {
      if (chunk === '{') depth++;
      else if (chunk === '}') {
        depth--;
        if (depth < inHover) inHover = 0;
      } else if (/@media[^{]*hover:\s*hover/.test(chunk)) inHover = depth + 1;
      else if (chunk.includes(':hover') && inHover === 0) offending.push(chunk.trim());
    }
    expect(offending).toEqual([]);
    expect(css).toContain('-webkit-tap-highlight-color: transparent');
  });

  it('shows the position of each app on the remote, and none on the hidden ones', () => {
    expect(root.querySelector('[data-pos="s1"]')?.textContent?.trim()).toBe('1');
    expect(root.querySelector('[data-pos="s3"]')?.textContent?.trim()).toBe('2');
    expect(root.querySelector('[data-pos="s2"]')).toBeNull();
  });

  it('has a drag handle on the left of the picture, named with the position, only on movable apps', async () => {
    const grip = root.querySelector<HTMLElement>('[data-grip="s1"]')!;
    expect(grip.getAttribute('aria-label')).toBe('Arrastar Spotify, posição 1 de 2');
    expect(grip.nextElementSibling?.matches('.pos')).toBe(true);
    expect(root.querySelector('[data-grip="s2"]')).toBeNull();
    await search('net');
    expect(root.querySelector('[data-grip]')).toBeNull();
  });

  it('moves the app with the arrow keys on the handle and keeps the focus there', async () => {
    const grip = root.querySelector<HTMLElement>('[data-grip="s1"]')!;
    grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    await render();
    expect(store.reorder).toHaveBeenCalledWith(['s3', 's2', 's1', 's4']);
    expect(document.activeElement).toBe(root.querySelector('[data-grip="s1"]'));
  });

  it('drags an app by the handle to the row it was dropped on', async () => {
    const rects: Record<string, [number, number]> = { s1: [0, 60], s3: [64, 124] };
    for (const [id, [top, bottom]] of Object.entries(rects)) {
      const row = root.querySelector<HTMLElement>(`[data-row="${id}"]`)!;
      row.getBoundingClientRect = () =>
        ({ top, bottom, height: bottom - top, left: 0, right: 100, width: 100 }) as DOMRect;
    }
    const grip = root.querySelector<HTMLElement>('[data-grip="s1"]')!;
    const fire = (type: string, y: number) =>
      grip.dispatchEvent(
        new PointerEvent(type, { clientY: y, pointerId: 1, button: 0, bubbles: true }),
      );
    fire('pointerdown', 30);
    await render();
    expect(root.querySelector('[data-row="s1"]')?.classList.contains('dragging')).toBe(true);
    fire('pointermove', 90);
    await render();
    // O retângulo da linha arrastada acompanha a transformação: simulado como o navegador faria.
    root.querySelector<HTMLElement>('[data-row="s1"]')!.getBoundingClientRect = () =>
      ({ top: 60, bottom: 120, height: 60, left: 0, right: 100, width: 100 }) as DOMRect;
    fire('pointerup', 90);
    await render();
    expect(store.reorder).toHaveBeenCalledWith(['s3', 's2', 's1', 's4']);
    expect(root.querySelector('.dragging')).toBeNull();
  });

  it('does not reorder when the handle is released where it started', async () => {
    const grip = root.querySelector<HTMLElement>('[data-grip="s1"]')!;
    for (const [id, top] of [
      ['s1', 0],
      ['s3', 64],
    ] as const) {
      root.querySelector<HTMLElement>(`[data-row="${id}"]`)!.getBoundingClientRect = () =>
        ({ top, bottom: top + 60, height: 60, left: 0, right: 100, width: 100 }) as DOMRect;
    }
    grip.dispatchEvent(
      new PointerEvent('pointerdown', { clientY: 30, pointerId: 1, bubbles: true }),
    );
    grip.dispatchEvent(new PointerEvent('pointerup', { clientY: 32, pointerId: 1, bubbles: true }));
    await render();
    expect(store.reorder).not.toHaveBeenCalled();
  });

  it('starts a new drag when the release of the previous one never reached the handle', async () => {
    const press = (id: string, pointerId: number) =>
      root
        .querySelector<HTMLElement>(`[data-grip="${id}"]`)!
        .dispatchEvent(
          new PointerEvent('pointerdown', { clientY: 30, pointerId, button: 0, bubbles: true }),
        );
    press('s1', 1);
    await render();
    press('s3', 2);
    await render();
    expect(root.querySelector('[data-row="s1"]')?.classList.contains('dragging')).toBe(false);
    expect(root.querySelector('[data-row="s3"]')?.classList.contains('dragging')).toBe(true);
  });

  it('drops on the row under the pointer when released before the row is redrawn', async () => {
    store.shortcuts.set([
      makeShortcut(1, { tvLabel: 'Spotify' }),
      makeShortcut(3, { tvLabel: 'Netflix' }),
      makeShortcut(5, { tvLabel: 'Plex' }),
    ]);
    await render();
    for (const [id, top] of [
      ['s1', 0],
      ['s3', 64],
      ['s5', 128],
    ] as const) {
      root.querySelector<HTMLElement>(`[data-row="${id}"]`)!.getBoundingClientRect = () =>
        ({ top, bottom: top + 60, height: 60, left: 0, right: 100, width: 100 }) as DOMRect;
    }
    const grip = root.querySelector<HTMLElement>('[data-grip="s3"]')!;
    for (const [type, clientY] of [
      ['pointerdown', 94],
      ['pointermove', 164],
      ['pointerup', 164],
    ] as const) {
      grip.dispatchEvent(
        new PointerEvent(type, { clientY, pointerId: 1, button: 0, bubbles: true }),
      );
    }
    await render();
    expect(store.reorder).toHaveBeenCalledWith(['s1', 's5', 's3']);
  });

  it('puts the row down when the handle loses the pointer capture', async () => {
    const grip = root.querySelector<HTMLElement>('[data-grip="s1"]')!;
    const fire = (type: string, clientY: number) =>
      grip.dispatchEvent(
        new PointerEvent(type, { clientY, pointerId: 1, button: 0, bubbles: true }),
      );
    fire('pointerdown', 30);
    fire('pointermove', 90);
    await render();
    const row = root.querySelector<HTMLElement>('[data-row="s1"]')!;
    expect(row.style.transform).toBe('translateY(60px)');
    fire('lostpointercapture', 90);
    await render();
    expect(row.classList.contains('dragging')).toBe(false);
    expect(row.style.transform).toBe('');
  });

  it('keeps dragging when another pointer is cancelled', async () => {
    const grip = root.querySelector<HTMLElement>('[data-grip="s1"]')!;
    const fire = (type: string, pointerId: number) =>
      grip.dispatchEvent(
        new PointerEvent(type, { clientY: 30, pointerId, button: 0, bubbles: true }),
      );
    fire('pointerdown', 1);
    await render();
    const row = root.querySelector<HTMLElement>('[data-row="s1"]')!;
    fire('pointercancel', 2);
    fire('lostpointercapture', 2);
    await render();
    expect(row.classList.contains('dragging')).toBe(true);
    fire('pointercancel', 1);
    await render();
    expect(row.classList.contains('dragging')).toBe(false);
  });

  it('draws no border around the app picture and keeps no default focus outline on its controls', () => {
    const icon = root.querySelector<HTMLElement>('app-tv-app-icon')!;
    const edge = getComputedStyle(icon).outlineColor;
    expect(['transparent', 'rgba(0, 0, 0, 0)']).toContain(edge);
    for (const control of root.querySelectorAll<HTMLElement>('.grip, .move')) {
      expect(getComputedStyle(control).outlineStyle).not.toBe('auto');
    }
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

  it('waits in silence before the skeleton, and never shows an empty card while the list has not arrived', async () => {
    store.shortcuts.set(null);
    await render();
    // A espera curta do store: o leitor de tela ouve "carregando", mas ainda não há desenho de esqueleto.
    expect(root.querySelector('.loading')).not.toBeNull();
    expect(root.querySelector('.ui-skeleton')).toBeNull();
    expect(root.querySelector('.empty')).toBeNull();
    store.shortcutsLoading.set(true);
    await render();
    expect(root.querySelectorAll('.ui-skeleton')).toHaveLength(3);
  });

  it('says the list could not be loaded and offers "Tentar de Novo", which reads everything again', async () => {
    store.shortcuts.set(null);
    store.shortcutsFailed.set(true);
    await render();
    expect(root.querySelector('.empty-title')?.textContent).toContain(
      'Não Foi Possível Carregar os Apps',
    );
    const retry = [...root.querySelectorAll<HTMLButtonElement>('.empty button')].find((b) =>
      b.textContent?.includes('Tentar de Novo'),
    )!;
    expect(retry).toBeDefined();
    retry.click();
    await render();
    expect(store.refresh).toHaveBeenCalledTimes(1);
  });
});

describe('AppsModal with a store search hook', () => {
  const open = async (...permissions: string[]) => {
    const hook = vi.fn<(query: string) => Promise<boolean>>().mockResolvedValue(true);
    TestBed.configureTestingModule({
      providers: [
        { provide: TvStore, useValue: createFakeTvStore() },
        { provide: TV_STORE_SEARCH, useValue: hook },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: '1',
      email: 'a@b.c',
      displayName: 'Alice',
      role: 'guest',
      permissions: ['module:tv', ...permissions],
    });
    const fixture = TestBed.createComponent(AppsModal);
    fixture.detectChanges();
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    const type = (text: string) => {
      const input = root.querySelector<HTMLInputElement>('input[type="search"]')!;
      input.value = text;
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };
    return { hook, root, type };
  };

  it('offers the search in the TV store with what was typed, only while searching', async () => {
    const { hook, root, type } = await open('tv:launch');
    expect(root.querySelector('.store')).toBeNull();
    type('plex');
    root.querySelector<HTMLButtonElement>('.store')!.click();
    expect(hook).toHaveBeenCalledWith('plex');
  });

  it('offers no store search to whoever cannot open apps on the TV', async () => {
    const { hook, root, type } = await open('tv:edit-shortcuts');
    type('plex');
    expect(root.querySelector('.store')).toBeNull();
    expect(hook).not.toHaveBeenCalled();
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
    expect(root.querySelectorAll('.row .ui-switch, .move')).toHaveLength(0);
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
