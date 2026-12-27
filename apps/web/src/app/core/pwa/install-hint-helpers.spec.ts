import type { InstallScope } from './install-hint-memory';
import {
  APP_LAUNCH_PARAM,
  APP_WINDOW_KEY,
  ALL_SCOPES,
  INSTALL_HINT_SESSION_KEY,
  INSTALL_HINT_SNOOZE_MS,
  INSTALL_HINT_SYNC_TIMEOUT_MS,
  INSTALL_OFFER_WAIT_MS,
  isStartPath,
  newIntentToken,
  readSessionShown,
  scopeOfPath,
} from './install-hint-helpers';

function sessionStorageWith(entries: Record<string, string>): Window {
  const store = new Map(Object.entries(entries));
  return {
    sessionStorage: {
      getItem: (key: string) => store.get(key) ?? null,
    },
  } as unknown as Window;
}

function sessionStorageThrowing(): Window {
  return {
    get sessionStorage(): Storage {
      throw new DOMException('bloqueado', 'SecurityError');
    },
  } as unknown as Window;
}

describe('install-hint helpers', () => {
  describe('constantes', () => {
    it('APP_LAUNCH_PARAM identifica o atalho na URL', () => {
      expect(APP_LAUNCH_PARAM).toBe('uniover_app');
    });

    it('APP_WINDOW_KEY guarda a janela da sessão', () => {
      expect(APP_WINDOW_KEY).toBe('uniover.app-window');
    });

    it('INSTALL_OFFER_WAIT_MS', () => {
      expect(INSTALL_OFFER_WAIT_MS).toBe(2500);
    });

    it('INSTALL_HINT_SNOOZE_MS são 30 dias', () => {
      expect(INSTALL_HINT_SNOOZE_MS).toBe(30 * 24 * 60 * 60 * 1000);
    });

    it('INSTALL_HINT_SESSION_KEY', () => {
      expect(INSTALL_HINT_SESSION_KEY).toBe('uniover.install-hint.session');
    });

    it('INSTALL_HINT_SYNC_TIMEOUT_MS', () => {
      expect(INSTALL_HINT_SYNC_TIMEOUT_MS).toBe(6000);
    });

    it('ALL_SCOPES é a raiz e os módulos com manifest', () => {
      expect(ALL_SCOPES).toEqual(['root', 'tv', 'treino', 'pc']);
    });
  });

  describe('scopeOfPath', () => {
    it.each<[string, string]>([
      ['/', 'root'],
      ['/treino/hoje', 'treino'],
      ['/tv', 'tv'],
      ['/pc', 'pc'],
      ['/ajustes/aparencia', 'root'],
      ['/TV', 'tv'],
      ['/treino?dia=1#hoje', 'treino'],
      ['/%74v', 'tv'], // o servidor decodifica o caminho
      ['/tvx', 'root'], // não é um módulo com manifest
      ['', 'root'],
    ])('de %s deriva %s', (path, expected) => {
      expect(scopeOfPath(path)).toBe(expected);
    });
  });

  describe('isStartPath', () => {
    it.each<[InstallScope, string, boolean]>([
      ['root', '/', true],
      ['root', '/treino/', false],
      ['root', '///', false],
      ['treino', '/treino', true],
      ['treino', '/treino/', true],
      ['treino', '/treino/hoje', false],
      ['treino', '/', false],
    ])('escopo %s no endereço %s é %s', (scope, pathname, expected) => {
      expect(isStartPath(scope, pathname)).toBe(expected);
    });
  });

  describe('readSessionShown', () => {
    it('é verdadeira só quando a chave da sessão é "1"', () => {
      expect(readSessionShown(sessionStorageWith({ [INSTALL_HINT_SESSION_KEY]: '1' }))).toBe(true);
      expect(readSessionShown(sessionStorageWith({ [INSTALL_HINT_SESSION_KEY]: '0' }))).toBe(false);
      expect(readSessionShown(sessionStorageWith({}))).toBe(false);
      expect(readSessionShown({} as unknown as Window)).toBe(false);
    });

    it('é falsa quando o armazenamento da sessão falta ou lança', () => {
      expect(readSessionShown(sessionStorageThrowing())).toBe(false);
      expect(readSessionShown(null)).toBe(false);
      expect(readSessionShown(undefined as unknown as Window)).toBe(false);
    });
  });

  describe('newIntentToken', () => {
    it('devolve um código não vazio', () => {
      expect(typeof newIntentToken()).toBe('string');
      expect(newIntentToken().length).toBeGreaterThan(0);
    });

    it('é um UUID quando o navegador oferece crypto.randomUUID', () => {
      if (typeof globalThis.crypto?.randomUUID !== 'function') return;
      expect(newIntentToken()).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    });
  });
});
