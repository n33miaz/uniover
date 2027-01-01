import { TestBed } from '@angular/core/testing';
import { RETRY_PAUSES_MS } from '../../../core/status/quiet-drop';
import { AppsModal } from '../ui/apps-modal';
import { ShortcutRow } from '../ui/shortcut-row';
import { TvAdbPermission } from './tv-adb-permission';
import { TvStore } from './tv-store';
import {
  api,
  createTvStore,
  disposeTvStore,
  emit,
  flush,
  help,
  hot,
  identify,
  online,
  problem,
  serverState,
  setVisibility,
  shortcut,
} from './tv-store-harness';
import type { TvShortcut, TvSummary } from './tv-types';

const TIMEOUT_MS = 8_000;
const FIRST = RETRY_PAUSES_MS[0];
const MINUTE = 60_000;

const tv = (id: string): TvSummary =>
  ({
    id,
    name: id,
    isDefault: id === 'casa',
    agentSlug: `pc-${id}`,
    kind: 'android',
    online: true,
    capabilities: ['tv.remote', 'tv.kind.android', 'tv.adb'],
  }) as unknown as TvSummary;

const hang = () => new Promise<never>(() => undefined);
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('TvStore: the list of apps comes by itself', () => {
  let store: TvStore;
  const ids = () => store.shortcuts()?.map((item) => item.id) ?? null;
  const started = async () => {
    store.start();
    await flush();
  };
  const silent = () => {
    expect(store.notice()).toBeNull();
    expect(help()).toBeNull();
  };

  beforeEach(() => {
    store = createTvStore();
    api.tvs.mockResolvedValue([tv('casa'), tv('amigo')]);
  });
  afterEach(() => disposeTvStore(store));

  describe('a reading that fails', () => {
    it('is made again after the growing pauses, with no event and no tap, until the apps come', async () => {
      api.shortcuts.mockRejectedValue(problem(500));
      await started();
      expect(api.shortcuts).toHaveBeenCalledTimes(1);
      for (const [index, pause] of RETRY_PAUSES_MS.entries()) {
        await pass(pause - 1);
        expect(api.shortcuts).toHaveBeenCalledTimes(index + 1);
        await pass(1);
        expect(api.shortcuts).toHaveBeenCalledTimes(index + 2);
      }

      api.shortcuts.mockResolvedValue([shortcut(1)]);
      await pass(MINUTE);
      expect(ids()).toEqual(['s1']);
      expect(store.shortcutsFailed()).toBe(false);
      const asked = api.shortcuts.mock.calls.length;
      // Less than the routine reading of every two minutes, which goes on.
      await pass(30_000);
      expect(api.shortcuts).toHaveBeenCalledTimes(asked);
      silent();
    });

    it('grows the pauses only up to a cap', async () => {
      api.shortcuts.mockRejectedValue(problem(500));
      await started();
      await pass(3 * MINUTE);
      const asked = api.shortcuts.mock.calls.length;
      await pass(MINUTE);
      expect(api.shortcuts.mock.calls.length).toBeGreaterThan(asked);
      expect(api.shortcuts.mock.calls.length).toBeLessThanOrEqual(asked + 3);
    });

    it('does not wait for an answer that never comes, and that answer replaces nothing later', async () => {
      let late!: (list: TvShortcut[]) => void;
      api.shortcuts.mockReturnValueOnce(new Promise((resolve) => (late = resolve)));
      api.shortcuts.mockResolvedValue([shortcut(2)]);
      await started();
      await pass(TIMEOUT_MS);
      expect(store.shortcutsFailed()).toBe(true);

      await pass(FIRST);
      expect(ids()).toEqual(['s2']);
      late([shortcut(1)]);
      await flush();
      expect(ids()).toEqual(['s2']);
    });

    it('stops when the screen closes', async () => {
      api.shortcuts.mockRejectedValue(problem(500));
      await started();
      store.stop();
      await pass(MINUTE);
      expect(api.shortcuts).toHaveBeenCalledTimes(1);
    });
  });

  it('an older answer never replaces the list that the stream brought meanwhile', async () => {
    let late!: (list: TvShortcut[]) => void;
    api.shortcuts.mockReturnValueOnce(new Promise((resolve) => (late = resolve)));
    await started();
    emit('tv.shortcuts', [shortcut(3)]);
    late([shortcut(1)]);
    await flush();
    expect(ids()).toEqual(['s3']);
  });

  it('offline: waits without reading, and reads when the network returns', async () => {
    online.set(false);
    await started();
    await pass(TIMEOUT_MS);
    expect(api.shortcuts).not.toHaveBeenCalled();
    expect(store.shortcutsFailed()).toBe(true);

    api.shortcuts.mockRejectedValueOnce(problem(500));
    online.set(true);
    window.dispatchEvent(new Event('online'));
    await pass(FIRST);
    expect(ids()).toEqual(['s1', 's2']);
  });

  it('the server back with no word from the browser: reads too', async () => {
    serverState.set('offline');
    await started();
    expect(ids()).toBeNull();
    serverState.set('ok');
    TestBed.tick();
    await pass(FIRST);
    expect(ids()).toEqual(['s1', 's2']);
  });

  it('a TV chosen after a failure starts its own pauses, and the former one reads nothing more', async () => {
    api.shortcuts.mockRejectedValue(problem(500));
    await started();
    await pass(FIRST + RETRY_PAUSES_MS[1]);
    api.shortcuts.mockClear();
    store.selectTv('amigo');
    await flush();
    expect(api.shortcuts).toHaveBeenCalledTimes(1);
    api.shortcuts.mockResolvedValue([shortcut(7)]);
    await pass(FIRST);
    expect(api.shortcuts).toHaveBeenCalledTimes(2);
    expect(ids()).toEqual(['s7']);
  });

  it('a record joined to another TV: the list of the one that stayed comes', async () => {
    api.shortcuts.mockRejectedValue(problem(409));
    await started();
    api.tvs.mockResolvedValue([tv('amigo')]);
    await store.refreshTvs();
    await flush();
    expect(store.selectedTv()?.id).toBe('amigo');
    api.shortcuts.mockResolvedValue([shortcut(4)]);
    await pass(FIRST);
    expect(ids()).toEqual(['s4']);
  });

  it('the first TV of the account, just added: its list comes, and nothing is read before it', async () => {
    api.tvs.mockResolvedValue([]);
    api.shortcuts.mockRejectedValue(problem(404));
    await started();
    api.shortcuts.mockClear();
    await pass(20_000);
    expect(api.shortcuts).not.toHaveBeenCalled();

    api.tvs.mockResolvedValue([tv('nova')]);
    api.shortcuts.mockResolvedValue([shortcut(5)]);
    await store.refreshTvs();
    await pass(FIRST);
    expect(store.selectedTv()?.id).toBe('nova');
    expect(ids()).toEqual(['s5']);
  });

  it('another account whose list of TVs fails: the list is asked again and the apps come', async () => {
    await started();
    api.tvs.mockRejectedValueOnce(problem(500));
    api.shortcuts.mockResolvedValue([shortcut(6)]);
    identify('2');
    TestBed.tick();
    await flush();
    expect(ids()).toBeNull();
    await pass(FIRST);
    expect(ids()).toEqual(['s6']);
  });

  it('a hidden tab reads nothing, and showing it starts the pauses again', async () => {
    api.shortcuts.mockRejectedValue(problem(500));
    await started();
    await pass(FIRST + RETRY_PAUSES_MS[1]);
    api.shortcuts.mockClear();
    setVisibility('hidden');
    await pass(5 * MINUTE);
    expect(api.shortcuts).not.toHaveBeenCalled();

    setVisibility('visible');
    await flush();
    expect(api.shortcuts).toHaveBeenCalledTimes(1);
    api.shortcuts.mockResolvedValue([shortcut(1)]);
    await pass(FIRST);
    expect(ids()).toEqual(['s1']);
  });

  it('the row and the panel already open fill without a tap', async () => {
    api.shortcuts.mockRejectedValue(problem(500));
    const panel = TestBed.createComponent(AppsModal);
    const row = TestBed.createComponent(ShortcutRow);
    row.componentRef.setInput('shortcuts', []);
    const show = () => {
      row.componentRef.setInput('shortcuts', store.shortcuts() ?? []);
      for (const view of [panel, row]) view.detectChanges();
    };
    await started();
    await pass(TIMEOUT_MS);
    show();
    expect(panel.nativeElement.textContent).toContain('Tentar de Novo');
    expect(row.nativeElement.querySelector('.hint')).not.toBeNull();

    api.shortcuts.mockResolvedValue([shortcut(1, { tvLabel: 'Filmes' })]);
    await pass(15_000);
    show();
    expect(panel.nativeElement.querySelector('.row .name').textContent).toBe('Filmes');
    expect(row.nativeElement.querySelector('.shortcut').getAttribute('aria-label')).toBe('Filmes');
    expect(panel.nativeElement.textContent).not.toContain('Tentar de Novo');
    silent();
  });

  describe('an empty list', () => {
    beforeEach(() => api.shortcuts.mockResolvedValue([]));

    it('is read again: the PC published the apps after the first reading', async () => {
      api.state.mockResolvedValue({ ...hot, agentOnline: false, connection: 'disconnected' });
      await started();
      expect(ids()).toEqual([]);
      api.shortcuts.mockResolvedValue([shortcut(1)]);
      await pass(FIRST);
      expect(ids()).toEqual(['s1']);
      expect(api.refreshShortcuts).not.toHaveBeenCalled();
    });

    it('is asked of the PC once by itself, in silence', async () => {
      await started();
      api.refreshShortcuts.mockImplementation(async () => {
        api.shortcuts.mockResolvedValue([shortcut(1)]);
      });
      await pass(FIRST);
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(1);
      expect(ids()).toEqual(['s1']);
      await pass(10 * MINUTE);
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(1);
      silent();
    });

    it('is asked again after growing pauses when the PC fails, and no failure is told', async () => {
      api.refreshShortcuts.mockRejectedValue(problem(504, 'agent-timeout'));
      await started();
      await pass(FIRST);
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(1);
      await pass(RETRY_PAUSES_MS[1] - 1);
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(1);
      await pass(1);
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(2);
      silent();
    });

    it('is not asked of the PC again so soon when the PC answered that there is nothing', async () => {
      await started();
      await pass(4 * MINUTE);
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(1);
      await pass(3 * MINUTE);
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(2);
    });

    it('is asked as soon as the PC comes back', async () => {
      const away = { ...hot, agentOnline: false, connection: 'disconnected' };
      api.state.mockResolvedValue(away);
      await started();
      await pass(3 * MINUTE);
      expect(api.refreshShortcuts).not.toHaveBeenCalled();
      emit('tv.state', hot);
      await pass(FIRST);
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(1);
    });

    it.each(['missing', 'pending'] as const)(
      'is not asked of the PC with the permission of the TV %s',
      async (adbPermission) => {
        api.state.mockResolvedValue({ ...hot, adbPermission });
        await started();
        await pass(MINUTE);
        expect(api.refreshShortcuts).not.toHaveBeenCalled();
      },
    );

    it('keeps the guard of the permission that a command found missing', async () => {
      await started();
      TestBed.inject(TvAdbPermission).needs.set(true);
      await pass(MINUTE);
      expect(api.refreshShortcuts).not.toHaveBeenCalled();
    });

    it('a request to the PC with no answer does not stop the readings', async () => {
      api.refreshShortcuts.mockReturnValue(hang());
      await started();
      await pass(FIRST + TIMEOUT_MS);
      api.shortcuts.mockResolvedValue([shortcut(1)]);
      await pass(RETRY_PAUSES_MS[1]);
      expect(ids()).toEqual(['s1']);
      silent();
    });
  });
});
