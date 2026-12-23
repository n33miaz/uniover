import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { TvApi } from './tv-api';
import {
  TV_LAYOUT_TEXT_SAVE_DELAY_MS,
  TV_PREFS_DEFAULTS,
  TvLayoutValue,
  TvPrefs,
  tvLayoutCacheKey,
  tvPrefsStorageKey,
} from './tv-prefs';
import { TvSelection } from './tv-selection';

const CASA = {
  id: 'casa',
  name: 'Casa',
  isDefault: true,
  agentSlug: null,
  kind: 'android' as const,
  online: true,
  capabilities: ['tv.key.INPUT'],
};
const RAPHAEL = { ...CASA, id: 'raphael', name: 'Raphael', isDefault: false };
const base = (name: string): TvLayoutValue => ({
  name,
  buttonSize: 'large',
  showMedia: false,
  showChannel: true,
  startPage: 'numbers',
  padSpeed: 'fast',
  pillLayout: 'row',
  extraKeys: ['INPUT'],
  dismissedSuggestions: [],
});

describe('base comum do controle', () => {
  let layouts: Map<string, TvLayoutValue>;
  let api: Pick<TvApi, 'layout' | 'seedLayout' | 'saveLayout'>;
  let prefs: TvPrefs;
  let selection: TvSelection;

  const settle = async () => {
    TestBed.tick();
    await Promise.resolve();
    await Promise.resolve();
  };

  beforeEach(() => {
    localStorage.clear();
    layouts = new Map();
    api = {
      layout: vi.fn(async (id: string) => layouts.get(id) ?? null),
      seedLayout: vi.fn(async (id: string, value: TvLayoutValue) => {
        if (layouts.has(id)) throw new Error('A base já existe.');
        layouts.set(id, value);
        return value;
      }),
      saveLayout: vi.fn(async (id: string, value: TvLayoutValue) => {
        layouts.set(id, value);
        return value;
      }),
    };
    TestBed.configureTestingModule({ providers: [{ provide: TvApi, useValue: api }] });
    TestBed.inject(SessionState).setUser({
      id: 'owner',
      email: 'owner@example.com',
      displayName: 'Dono',
      role: 'owner',
    });
    selection = TestBed.inject(TvSelection);
    prefs = TestBed.inject(TvPrefs);
  });

  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('semeia uma única vez as escolhas locais do dono e compartilha a base', async () => {
    localStorage.setItem(
      tvPrefsStorageKey('owner'),
      JSON.stringify({ name: 'Sala', buttonSize: 'large', vibration: false }),
    );
    // A preferência já estava guardada antes de o serviço nascer.
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [{ provide: TvApi, useValue: api }] });
    TestBed.inject(SessionState).setUser({
      id: 'owner',
      email: 'owner@example.com',
      displayName: 'Dono',
      role: 'owner',
    });
    selection = TestBed.inject(TvSelection);
    prefs = TestBed.inject(TvPrefs);
    selection.setTvs([CASA]);
    await settle();
    expect(api.seedLayout).toHaveBeenCalledTimes(1);
    expect(layouts.get('casa')?.name).toBe('Sala');
    expect(layouts.get('casa')).not.toHaveProperty('vibration');
    expect(prefs.vibration()).toBe(false);
    await settle();
    expect(api.seedLayout).toHaveBeenCalledTimes(1);
  });

  it('sends only the last of several quick changes to the server', async () => {
    layouts.set('casa', base('Sala'));
    selection.setTvs([CASA]);
    await settle();
    const saves = vi.mocked(api.saveLayout).mock.calls.length;
    for (const name of ['S', 'Sa', 'Sal', 'Sala 2']) prefs.set({ name });
    prefs.flush();
    await new Promise((done) => setTimeout(done));
    const sent = vi.mocked(api.saveLayout).mock.calls.slice(saves);
    expect(sent).toHaveLength(1);
    expect(sent[0][1].name).toBe('Sala 2');
    expect(layouts.get('casa')?.name).toBe('Sala 2');
  });

  it('saves a typed nickname once the typing stops, even with the server answering between keys', async () => {
    layouts.set('casa', base('Sala'));
    selection.setTvs([CASA]);
    await settle();
    const saves = vi.mocked(api.saveLayout).mock.calls.length;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      for (const name of ['S', 'Sa', 'Sal']) {
        prefs.set({ name });
        // A renewed TV list reads the shared layout again while the owner is still typing.
        selection.setTvs([{ ...CASA }]);
        await vi.advanceTimersByTimeAsync(100);
      }
      expect(vi.mocked(api.saveLayout).mock.calls).toHaveLength(saves);
      expect(prefs.name()).toBe('Sal');
      await vi.advanceTimersByTimeAsync(TV_LAYOUT_TEXT_SAVE_DELAY_MS);
    } finally {
      vi.useRealTimers();
    }
    const sent = vi.mocked(api.saveLayout).mock.calls.slice(saves);
    expect(sent).toHaveLength(1);
    expect(sent[0][1]).toEqual({ ...base('Sala'), name: 'Sal' });
  });

  it('keeps the rest of the shared layout when the owner renames before it loads', async () => {
    layouts.set('casa', base('Sala'));
    let answer!: () => void;
    const loaded = new Promise<void>((done) => (answer = done));
    api.layout = vi.fn(async (id: string) => {
      await loaded;
      return layouts.get(id) ?? null;
    });
    selection.setTvs([CASA]);
    await settle();
    prefs.set({ name: 'Sala 2' });
    prefs.flush();
    await settle();
    // Nothing is known about the stored layout yet: sending now would replace it with the defaults.
    expect(api.saveLayout).not.toHaveBeenCalled();
    expect(prefs.name()).toBe('Sala 2');

    answer();
    await vi.waitFor(() => expect(layouts.get('casa')?.name).toBe('Sala 2'));
    expect(layouts.get('casa')).toEqual({ ...base('Sala'), name: 'Sala 2' });
    expect(prefs.buttonSize()).toBe('large');
    expect(prefs.showMedia()).toBe(false);
  });

  it('shows the nickname of a TV that is no longer the current one', async () => {
    layouts.set('casa', base(''));
    layouts.set('raphael', base('Raphael'));
    selection.setTvs([CASA, RAPHAEL]);
    await settle();
    prefs.set({ name: 'Sala' });
    prefs.flush();
    await settle();
    selection.select('raphael');
    await settle();
    expect(prefs.nameOf(CASA)).toBe('Sala');
    expect(prefs.nameOf(RAPHAEL)).toBe('Raphael');

    // A guest's own nickname wins over the shared one, on every row.
    TestBed.inject(SessionState).setUser({
      id: 'alice',
      email: 'alice@example.com',
      displayName: 'Alice',
      role: 'guest',
    });
    selection.setTvs([CASA, RAPHAEL]);
    selection.select('casa');
    await settle();
    prefs.set({ name: 'Minha sala' });
    selection.select('raphael');
    await settle();
    expect(prefs.nameOf(CASA)).toBe('Minha sala');
  });

  it('dono grava na base e convidado altera só o próprio ajuste', async () => {
    layouts.set('casa', base('Sala'));
    selection.setTvs([CASA]);
    await settle();
    prefs.set({ buttonSize: 'compact' });
    await settle();
    expect(layouts.get('casa')?.buttonSize).toBe('compact');
    const saves = vi.mocked(api.saveLayout).mock.calls.length;
    prefs.set({ vibration: false });
    await settle();
    expect(vi.mocked(api.saveLayout).mock.calls).toHaveLength(saves);
    expect(layouts.get('casa')).not.toHaveProperty('vibration');

    TestBed.inject(SessionState).setUser({
      id: 'alice',
      email: 'alice@example.com',
      displayName: 'Alice',
      role: 'guest',
    });
    // Trocar de conta zera a lista de TVs; o app a pede de novo para a conta nova.
    selection.setTvs([CASA]);
    await settle();
    expect(prefs.name()).toBe('Sala');
    expect(prefs.buttonSize()).toBe('compact');
    prefs.set({ name: 'Meu nome' });
    await settle();
    expect(prefs.name()).toBe('Meu nome');
    expect(layouts.get('casa')?.name).toBe('Sala');
    expect(JSON.parse(localStorage.getItem(tvPrefsStorageKey('alice')) ?? '{}')).toEqual({
      name: 'Meu nome',
    });
  });

  it('teclado numérico e touchpad ficam no aparelho do dono, fora da base comum', async () => {
    layouts.set('casa', base('Sala'));
    selection.setTvs([CASA]);
    await settle();
    expect(prefs.showNumbers()).toBe(false);
    expect(prefs.showTouchpad()).toBe(false);
    const saves = vi.mocked(api.saveLayout).mock.calls.length;
    prefs.set({ showNumbers: true, showTouchpad: true });
    await settle();
    expect(prefs.showNumbers()).toBe(true);
    expect(prefs.showTouchpad()).toBe(true);
    expect(vi.mocked(api.saveLayout).mock.calls).toHaveLength(saves);
    expect(layouts.get('casa')).not.toHaveProperty('showNumbers');
    expect(layouts.get('casa')).not.toHaveProperty('showTouchpad');
    expect(JSON.parse(localStorage.getItem(tvPrefsStorageKey('owner')) ?? '{}')).toMatchObject({
      showNumbers: true,
      showTouchpad: true,
    });
    // Uma mudança da base depois não leva as duas chaves junto.
    prefs.set({ buttonSize: 'compact' });
    await settle();
    expect(layouts.get('casa')).not.toHaveProperty('showNumbers');
    expect(prefs.showTouchpad()).toBe(true);
  });

  it('nomes dos apps e logo inteiro ficam no aparelho do dono, fora da base comum', async () => {
    layouts.set('casa', base('Sala'));
    selection.setTvs([CASA]);
    await settle();
    const saves = vi.mocked(api.saveLayout).mock.calls.length;
    prefs.set({ showAppNames: true, wholeLogo: true });
    await settle();
    expect(prefs.showAppNames()).toBe(true);
    expect(prefs.wholeLogo()).toBe(true);
    expect(vi.mocked(api.saveLayout).mock.calls).toHaveLength(saves);
    prefs.set({ buttonSize: 'compact' });
    await settle();
    expect(layouts.get('casa')).not.toHaveProperty('showAppNames');
    expect(layouts.get('casa')).not.toHaveProperty('wholeLogo');
  });

  it('voltar ao padrão limpa o ajuste da convidada e revela a base atual', async () => {
    layouts.set('casa', base('Sala'));
    TestBed.inject(SessionState).setUser({
      id: 'alice',
      email: 'alice@example.com',
      displayName: 'Alice',
      role: 'guest',
    });
    selection.setTvs([CASA]);
    await settle();
    prefs.set({ name: 'Pessoal', vibration: false });
    expect(prefs.customized()).toBe(true);
    prefs.reset();
    expect(prefs.name()).toBe('Pessoal');
    expect(prefs.buttonSize()).toBe('large');
    expect(prefs.vibration()).toBe(TV_PREFS_DEFAULTS.vibration);
    expect(prefs.customized()).toBe(false);
    expect(JSON.parse(localStorage.getItem(tvPrefsStorageKey('alice')) ?? '{}')).toEqual({
      name: 'Pessoal',
    });
  });

  it('keeps the guest nickname on reset and does not count it as a customization', async () => {
    layouts.set('casa', base('Sala'));
    TestBed.inject(SessionState).setUser({
      id: 'alice',
      email: 'alice@example.com',
      displayName: 'Alice',
      role: 'guest',
    });
    selection.setTvs([CASA]);
    await settle();
    prefs.set({ name: 'Pessoal' });
    expect.soft(prefs.customized()).toBe(false);
    prefs.reset();
    expect(prefs.name()).toBe('Pessoal');
    expect(JSON.parse(localStorage.getItem(tvPrefsStorageKey('alice')) ?? '{}')).toEqual({
      name: 'Pessoal',
    });
  });

  it('keeps the server nickname when the owner resets before the layout loads', async () => {
    layouts.set('casa', base('Sala'));
    let answer!: () => void;
    const loaded = new Promise<void>((done) => (answer = done));
    api.layout = vi.fn(async (id: string) => {
      await loaded;
      return layouts.get(id) ?? null;
    });
    selection.setTvs([CASA]);
    await settle();
    prefs.reset();

    answer();
    await vi.waitFor(() => expect(api.saveLayout).toHaveBeenCalled());
    expect(layouts.get('casa')?.name).toBe('Sala');
    expect(layouts.get('casa')?.buttonSize).toBe(TV_PREFS_DEFAULTS.buttonSize);
    expect(prefs.name()).toBe('Sala');
  });

  it('troca de TV lê outra base e outra cópia local sem misturar os ajustes', async () => {
    layouts.set('casa', base('Sala'));
    layouts.set('raphael', base('Raphael'));
    TestBed.inject(SessionState).setUser({
      id: 'alice',
      email: 'alice@example.com',
      displayName: 'Alice',
      role: 'guest',
    });
    selection.setTvs([CASA, RAPHAEL]);
    await settle();
    prefs.set({ name: 'Minha sala' });
    selection.select('raphael');
    await settle();
    expect(prefs.name()).toBe('Raphael');
    prefs.set({ buttonSize: 'compact' });
    selection.select('casa');
    await settle();
    expect(prefs.name()).toBe('Minha sala');
    expect(prefs.buttonSize()).toBe('large');
    expect(JSON.parse(localStorage.getItem(tvLayoutCacheKey('raphael')) ?? '{}').name).toBe(
      'Raphael',
    );
  });

  it('abre a última base conhecida sem rede e sem a lista de TVs', async () => {
    layouts.set('casa', base('Sala offline'));
    selection.setTvs([CASA]);
    await settle();
    expect(prefs.name()).toBe('Sala offline');

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        {
          provide: TvApi,
          useValue: {
            ...api,
            layout: vi.fn(async () => {
              throw new Error('offline');
            }),
          },
        },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: 'owner',
      email: 'owner@example.com',
      displayName: 'Dono',
      role: 'owner',
    });
    const offlinePrefs = TestBed.inject(TvPrefs);
    expect(offlinePrefs.name()).toBe('Sala offline');
  });

  it('keeps a nickname saved on another device when only the size changes here', async () => {
    layouts.set('casa', base('Sala'));
    selection.setTvs([CASA]);
    await settle();
    // Another device renames the TV after this one read the layout.
    layouts.set('casa', base('Quarto'));
    prefs.set({ buttonSize: 'compact' });
    await vi.waitFor(() => expect(layouts.get('casa')?.buttonSize).toBe('compact'));
    expect(layouts.get('casa')).toEqual({ ...base('Quarto'), buttonSize: 'compact' });
    await vi.waitFor(() => expect(prefs.name()).toBe('Quarto'));
  });

  it('keeps the change pending when the read before saving fails', async () => {
    layouts.set('casa', base('Sala'));
    selection.setTvs([CASA]);
    await settle();
    const read = api.layout;
    api.layout = vi.fn(async () => {
      throw new Error('offline');
    });
    prefs.set({ buttonSize: 'compact' });
    await new Promise((done) => setTimeout(done));
    expect(api.saveLayout).not.toHaveBeenCalled();
    expect(prefs.buttonSize()).toBe('compact');

    layouts.set('casa', base('Quarto'));
    api.layout = read;
    selection.setTvs([{ ...CASA }]);
    await vi.waitFor(() =>
      expect(layouts.get('casa')).toEqual({ ...base('Quarto'), buttonSize: 'compact' }),
    );
  });

  it('envia uma mudança do dono feita sem rede na próxima leitura', async () => {
    layouts.set('casa', base('Sala'));
    selection.setTvs([CASA]);
    await settle();
    api.saveLayout = vi.fn(async () => {
      throw new Error('offline');
    });
    prefs.set({ name: 'Sala nova' });
    await settle();
    expect(layouts.get('casa')?.name).toBe('Sala');
    expect(prefs.name()).toBe('Sala nova');

    api.saveLayout = vi.fn(async (id: string, value: TvLayoutValue) => {
      layouts.set(id, value);
      return value;
    });
    selection.setTvs([{ ...CASA }]);
    await vi.waitFor(() => expect(layouts.get('casa')?.name).toBe('Sala nova'));
    expect(prefs.name()).toBe('Sala nova');
  });
});
