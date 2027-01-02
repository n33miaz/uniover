import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../../core/session/session-state';
import { makeShortcut } from '../../tv-test-kit';
import { TvLivreStore } from './livre-store';
import { createLivreStore, failure, makeLivreFakes, settle, view } from './livre-store-test-kit';
import { DEFAULT_LIVRE_CONFIG } from './livre-types';

/** A configuração padrão com estes apps escolhidos, como o servidor a devolve depois de guardar. */
function normalizedWith(items: string[]) {
  return {
    ...DEFAULT_LIVRE_CONFIG,
    apps: { ...DEFAULT_LIVRE_CONFIG.apps, mode: 'listed' as const, items },
  };
}

describe('TvLivreStore', () => {
  const calls: string[] = [];
  const fakes = makeLivreFakes();
  const { api, tvApi } = fakes;
  let store: TvLivreStore;

  beforeEach(() => {
    calls.length = 0;
    store = createLivreStore(fakes);
  });

  afterEach(() => localStorage.clear());

  async function open() {
    store.start();
    await settle();
  }

  describe('opening', () => {
    it('shows the wait only until the first state arrives, then builds the draft from it', async () => {
      store.start();
      expect(store.loading()).toBe(true);
      expect(store.view()).toBeNull();
      await settle();
      expect(store.loading()).toBe(false);
      expect(store.view()?.version).toBe('1.0.0');
      expect(store.draft()?.apps.mode).toBe('all');
      expect(store.dirty()).toBe(false);
    });

    it('takes name and icon of the apps from the shortcuts of the TV', async () => {
      await open();
      const names = store.groups().others.map((row) => row.label);
      expect(names).toEqual(['Alfa', 'Beta']);
      expect(store.groups().factory.map((row) => row.package)).toEqual(['com.exemplo.fabrica']);
    });

    it('shows the screen as soon as the state arrives, with names from the package until the shortcuts come', async () => {
      let release!: (list: ReturnType<typeof makeShortcut>[]) => void;
      tvApi.shortcuts.mockReturnValue(new Promise((resolve) => (release = resolve)));
      store.start();
      await settle();
      expect(store.loading()).toBe(false);
      expect(store.view()).not.toBeNull();
      expect(store.groups().others.map((row) => row.label)).toEqual(['Alfa', 'Beta']);
      expect(store.groups().others[0].subject.iconDataUri).toBeNull();
      release([makeShortcut(1, { package: 'com.exemplo.beta', tvLabel: 'Bê' })]);
      await settle();
      expect(store.groups().others.map((row) => row.label)).toEqual(['Alfa', 'Bê']);
    });

    it('still lists the apps when the shortcuts cannot be read', async () => {
      tvApi.shortcuts.mockRejectedValue(new Error('sem atalhos'));
      await open();
      expect(store.groups().others).toHaveLength(2);
      expect(store.loadFailure()).toBeNull();
    });

    it('gives a short sentence when the first reading fails, and recovers on retry', async () => {
      api.get.mockRejectedValueOnce(
        failure(503, { type: 'https://uniover.app/problems/agent-offline' }),
      );
      await open();
      expect(store.view()).toBeNull();
      expect(store.loadFailure()).toContain('O PC está desligado');
      await store.load();
      expect(store.loadFailure()).toBeNull();
      expect(store.view()).not.toBeNull();
    });

    it('keeps the screen on a failed refresh once there is a state, as a notice', async () => {
      await open();
      api.get.mockRejectedValueOnce(failure(504));
      await store.load();
      expect(store.view()).not.toBeNull();
      expect(store.loadFailure()).toBeNull();
      expect(store.notice()?.kind).toBe('error');
    });

    it('does not read anything after stop until it is started again', async () => {
      await open();
      store.stop();
      expect(api.get).toHaveBeenCalledTimes(1);
    });
  });

  describe('what the screen may do', () => {
    it('can use the TV only with the agent at hand and a compatible TV', async () => {
      api.get.mockResolvedValue(view({ available: true, supported: null }));
      await open();
      expect(store.canUse()).toBe(true);
      expect(store.block()).toBeNull();

      api.get.mockResolvedValue(view({ available: false, supported: true }));
      await store.load();
      expect(store.canUse()).toBe(false);
      expect(store.block()).toBe('offline');
      expect(store.restoreVisible()).toBe(true);

      api.get.mockResolvedValue(view({ available: true, supported: false }));
      await store.load();
      expect(store.block()).toBe('unsupported');
      expect(store.restoreVisible()).toBe(false);
    });
  });

  describe('choosing and ordering apps', () => {
    it('chosen apps become "listed" in order, none means "all" with the factory hidden', async () => {
      await open();
      store.setAppChosen('com.exemplo.beta', true);
      store.setAppChosen('com.exemplo.alfa', true);
      expect(store.draft()?.apps).toMatchObject({
        mode: 'listed',
        items: ['com.exemplo.beta', 'com.exemplo.alfa'],
        showFactory: false,
      });
      expect(store.preview().map((row) => row.label)).toEqual(['Beta', 'Alfa']);
      store.moveApp('com.exemplo.alfa', -1);
      expect(store.draft()?.apps.items).toEqual(['com.exemplo.alfa', 'com.exemplo.beta']);
      store.setAppChosen('com.exemplo.alfa', false);
      store.setAppChosen('com.exemplo.beta', false);
      expect(store.draft()?.apps.mode).toBe('all');
      expect(store.preview().map((row) => row.label)).toEqual(['Alfa', 'Beta']);
    });

    it('knows when there is something not sent to the TV yet', async () => {
      await open();
      expect(store.dirty()).toBe(false);
      store.setAppChosen('com.exemplo.alfa', true);
      expect(store.dirty()).toBe(true);
      store.setAppChosen('com.exemplo.alfa', false);
      expect(store.dirty()).toBe(false);
    });
  });

  describe('what is left to take to the TV', () => {
    it('is pending only with a change, and Descartar puts the draft back to what is saved', async () => {
      await open();
      expect(store.pending()).toBe(false);
      store.setAppChosen('com.exemplo.beta', true);
      expect(store.pending()).toBe(true);
      store.discard();
      expect(store.pending()).toBe(false);
      expect(store.draft()?.apps.items).toEqual([]);
      expect(store.notice()).toBeNull();
    });

    it('stays pending after a save that the TV did not apply, until applying works', async () => {
      await open();
      store.setAppChosen('com.exemplo.beta', true);
      api.saveConfig.mockResolvedValue(view({ config: normalizedWith(['com.exemplo.beta']) }));
      api.apply.mockRejectedValueOnce(failure(502, { agentError: 'push_failed' }));
      expect(await store.apply()).toBe(false);
      expect(store.dirty()).toBe(false);
      expect(store.pending()).toBe(true);
      api.apply.mockResolvedValue(view({ config: normalizedWith(['com.exemplo.beta']) }));
      expect(await store.apply()).toBe(true);
      expect(store.pending()).toBe(false);
    });

    it('forgets a failed apply when the account or the TV changes', async () => {
      await open();
      store.setAppChosen('com.exemplo.beta', true);
      api.saveConfig.mockResolvedValue(view({ config: normalizedWith(['com.exemplo.beta']) }));
      api.apply.mockRejectedValue(new Error('x'));
      await store.apply();
      expect(store.pending()).toBe(true);
      TestBed.inject(SessionState).setUser({
        id: 'outra',
        email: 'o@exemplo.com',
        displayName: 'Outra',
        role: 'owner',
      });
      await settle();
      expect(store.pending()).toBe(false);
    });
  });

  describe('the apps of the control', () => {
    const control = [
      makeShortcut(1, { package: 'com.exemplo.beta', tvLabel: 'Beta' }),
      makeShortcut(2, { package: 'com.exemplo.alfa', tvLabel: 'Alfa' }),
      makeShortcut(3, { package: 'com.exemplo.fabrica', enabled: false }),
    ];

    it('is not offered until the shortcuts arrive', async () => {
      tvApi.shortcuts.mockReturnValue(new Promise(() => undefined));
      await open();
      expect(store.controlApps()).toEqual([]);
      expect(store.canUseControlApps()).toBe(false);
    });

    it('does not copy the order of an earlier visit: only the shortcuts of the current reading count', async () => {
      tvApi.shortcuts.mockResolvedValue(control);
      await open();
      expect(store.controlApps()).toEqual(['com.exemplo.beta', 'com.exemplo.alfa']);
      store.stop();

      // A segunda abertura da mesma TV: a pessoa mudou o controle desde a visita anterior, e a resposta ainda não chegou.
      let release!: (list: ReturnType<typeof makeShortcut>[]) => void;
      tvApi.shortcuts.mockReturnValue(new Promise((resolve) => (release = resolve)));
      await open();
      expect(store.view()).not.toBeNull();
      expect(store.controlApps()).toEqual([]);
      expect(store.canUseControlApps()).toBe(false);
      store.useControlApps();
      expect(store.dirty()).toBe(false);
      // Os nomes da visita anterior seguem como reserva.
      expect(store.groups().others.map((row) => row.label)).toContain('Alfa');

      release([
        makeShortcut(1, { package: 'com.exemplo.alfa', tvLabel: 'Alfa' }),
        makeShortcut(2, { package: 'com.exemplo.beta', tvLabel: 'Beta', enabled: false }),
      ]);
      await settle();
      expect(store.controlApps()).toEqual(['com.exemplo.alfa']);
      expect(store.canUseControlApps()).toBe(true);
    });

    it('does not offer the control apps either when the current reading of the shortcuts fails', async () => {
      tvApi.shortcuts.mockResolvedValue(control);
      await open();
      store.stop();
      tvApi.shortcuts.mockRejectedValue(new Error('sem atalhos'));
      await open();
      expect(store.canUseControlApps()).toBe(false);
    });

    it('copies the pinned apps, in the same order, to the draft for the person to check and apply', async () => {
      tvApi.shortcuts.mockResolvedValue(control);
      await open();
      expect(store.controlApps()).toEqual(['com.exemplo.beta', 'com.exemplo.alfa']);
      expect(store.canUseControlApps()).toBe(true);
      store.setAppChosen('com.exemplo.fabrica', true);
      store.useControlApps();
      expect(store.draft()?.apps.items).toEqual(['com.exemplo.beta', 'com.exemplo.alfa']);
      expect(store.dirty()).toBe(true);
      expect(store.canUseControlApps()).toBe(false);
      expect(api.saveConfig).not.toHaveBeenCalled();
    });
  });
});
