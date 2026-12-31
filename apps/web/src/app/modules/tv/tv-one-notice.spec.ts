import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SLOW_COMMAND_CONFIG, SlowCommandWatch } from '../../core/connectivity/slow-command';
import { SessionNotice } from '../../core/session/session-notice';
import { SessionState } from '../../core/session/session-state';
import { TvAdbPermission } from '../../modules/tv/data/tv-adb-permission';
import { TvAddApi } from './data/tv-add-api';
import { TvApi } from './data/tv-api';
import { TvStore } from './data/tv-store';
import { TvPage } from './tv-page';
import { FakeTvStore, HOT, createFakeTvStore, makeTv } from './tv-test-kit';

interface Source {
  readonly name: string;
  /** The one line it writes. */
  readonly label: string;
  /** Sources of the same group never happen together (they are states of one thing). */
  readonly groups: readonly string[];
  readonly raise: () => void;
}

describe('TV screen: one notice at a time', () => {
  let store: FakeTvStore;
  let permission: TvAdbPermission;
  let fixture: ReturnType<typeof TestBed.createComponent<TvPage>>;
  let root: HTMLElement;

  const render = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  /** The one container of the screen, there with or without something to say. */
  const line = () => root.querySelector<HTMLElement>('.tv-notice')!;
  const shown = () =>
    line().classList.contains('shown')
      ? (line().querySelector('.label')?.textContent?.trim() ?? '')
      : null;
  const heard = () => line().querySelector('[role]')?.textContent?.replace(/\s+/g, ' ').trim();
  const lineButton = () => line().querySelector<HTMLButtonElement>('.act');
  const dialogSheet = () => root.querySelector('app-tv-adb-permission .sheet:not(.notice-leave)');

  const status = (value: 'pc-off' | 'offline' | 'tv-waking' | 'unresponsive' | 'not-paired') => {
    store.status.set(value);
    store.pcOff.set(value === 'pc-off');
    store.canSend.set(value !== 'pc-off' && value !== 'offline');
  };

  /** Highest priority first: what asks for an action, then an error, then progress, then information. */
  const SOURCES: readonly Source[] = [
    {
      name: 'the permission request',
      label: 'Aceite na TV',
      groups: ['adb-ask'],
      raise: () => permission.sheetOpen.set(true),
    },
    {
      name: 'the accept-on-the-TV notice',
      label: 'Aceite na TV',
      groups: ['adb-ask', 'adb-note'],
      raise: () => permission.waiting.set(true),
    },
    {
      name: 'the pairing notice',
      label: 'Pareie a TV',
      groups: ['status', 'other'],
      raise: () => status('not-paired'),
    },
    {
      name: 'the other TV offer',
      label: 'Outra TV Ligada',
      groups: ['other'],
      raise: () => {
        const other = makeTv('tv2');
        store.tvs.set([makeTv('tv1'), other]);
        store.otherTv.set(other);
      },
    },
    {
      name: 'the PC off notice',
      label: 'Falha ao Conectar',
      groups: ['status', 'wake-hidden'],
      raise: () => status('pc-off'),
    },
    {
      name: 'the no answer notice',
      label: 'TV sem Resposta',
      groups: ['status'],
      raise: () => {
        status('unresponsive');
        store.canTurnOn.set(false);
        store.disabledReason.set('No answer.');
      },
    },
    {
      name: 'the wake notice',
      label: 'Use o Controle da TV',
      groups: ['wake-hidden'],
      raise: () => store.state.set({ ...HOT, wakeHints: ['replug'] }),
    },
    {
      name: 'a failed key',
      label: 'Toque de Novo',
      groups: ['toast'],
      raise: () => store.notice.set({ kind: 'error', text: 'Failed.' }),
    },
    {
      name: 'the offline notice',
      label: 'Sem Conexão',
      groups: ['status', 'other'],
      raise: () => status('offline'),
    },
    {
      name: 'the slow command notice',
      label: 'TV sem Resposta',
      groups: [],
      raise: () => void TestBed.inject(SlowCommandWatch).begin('tv'),
    },
    {
      name: 'the TV starting notice',
      label: 'Ligando',
      groups: ['status', 'other'],
      raise: () => status('tv-waking'),
    },
    {
      name: 'the session notice',
      label: 'Sessão a Confirmar',
      groups: [],
      raise: () => {
        // A session that was valid in this page: no quiet time of the opening.
        const session = TestBed.inject(SessionState);
        session.setToken('t', 0);
        TestBed.tick();
        session.setPending();
      },
    },
  ];

  const PAIRS = SOURCES.flatMap((first, at) =>
    SOURCES.slice(at + 1)
      .filter((second) => !first.groups.some((group) => second.groups.includes(group)))
      .map((second) => [first.name, second.name, first, second] as const),
  );

  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    await render();
  };

  beforeEach(async () => {
    localStorage.clear();
    store = createFakeTvStore();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: TvStore, useValue: store },
        { provide: TvApi, useValue: { hasPcPairingHistory: vi.fn().mockResolvedValue(false) } },
        { provide: TvAddApi, useValue: { pcs: vi.fn().mockResolvedValue([]) } },
        {
          provide: SLOW_COMMAND_CONFIG,
          useValue: {
            thresholdMs: { tv: 0, pc: 0, training: 0 },
            longThresholdMs: { tv: 0, pc: 0, training: 0 },
          },
        },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: 'tv-notice-user',
      email: 'tv@example.com',
      displayName: 'TV',
    });
    permission = TestBed.inject(TvAdbPermission);
    fixture = TestBed.createComponent(TvPage);
    root = fixture.nativeElement;
    await render();
  });

  afterEach(() => {
    fixture.destroy();
    localStorage.clear();
  });

  it.each(SOURCES.map((source) => [source.name, source] as const))(
    'shows %s when it is alone',
    async (_name, source) => {
      source.raise();
      await settle();
      expect(shown()).toBe(source.label);
    },
  );

  it.each(PAIRS)('with %s and %s, shows only the first', async (_a, _b, first, second) => {
    const before = line();
    second.raise();
    await settle();
    expect(shown()).toBe(second.label);
    first.raise();
    await settle();
    expect(shown()).toBe(first.label);
    // Always the same element, and the only one: the new notice replaced what was inside.
    expect([...root.querySelectorAll('.tv-notice')]).toEqual([before]);
    expect(before.querySelectorAll('.label')).toHaveLength(1);
  });

  it('brings back what was waiting once the one in front is over', async () => {
    status('tv-waking');
    store.notice.set({ kind: 'error', text: 'Failed.' });
    await settle();
    expect(shown()).toBe('Toque de Novo');
    store.notice.set(null);
    await settle();
    expect(shown()).toBe('Ligando');
  });

  it('keeps the container in its place with nothing to say', async () => {
    expect(line()).not.toBeNull();
    expect(shown()).toBeNull();
    expect(line().querySelector('button')).toBeNull();
  });

  it('shows the permission result and announces the command result', async () => {
    store.notice.set({ kind: 'info', text: 'App aberto na TV.' });
    permission.done.set(true);
    await settle();
    expect(shown()).toBe('TV liberada');
    const spoken = [...root.querySelectorAll('.ui-visually-hidden[role="status"]')].map((item) =>
      item.textContent?.trim(),
    );
    expect(spoken).toContain('App aberto na TV.');
    expect(heard()).toContain('Pronto: a TV liberou o UniOver.');
  });

  it('reads the whole sentence after the label, as an alert only for errors', async () => {
    store.notice.set({ kind: 'error', text: 'Esta TV não tem essa tecla.' });
    await settle();
    expect(shown()).toBe('Use o Controle da TV');
    expect(heard()).toBe('Use o Controle da TV Esta TV não tem essa tecla.');
    expect(line().querySelector('[role]')?.getAttribute('role')).toBe('alert');
    store.notice.set(null);
    status('tv-waking');
    await settle();
    expect(line().querySelector('[role]')?.getAttribute('role')).toBe('status');
  });

  it('tells the whole session sentence, and the strip of the app stays out while the page lives', async () => {
    const strip = TestBed.createComponent(SessionNotice);
    const stripLine = () => (strip.nativeElement as HTMLElement).querySelector('.notice');
    SOURCES.find((source) => source.name === 'the session notice')!.raise();
    await settle();
    strip.detectChanges();
    expect(shown()).toBe('Sessão a Confirmar');
    expect(heard()).toBe(
      'Sessão a Confirmar Sessão a confirmar. Assim que houver conexão o app confirma sozinho; nada foi apagado.',
    );
    expect(line().dataset['level']).toBe('info');
    expect(stripLine()).toBeNull();
    fixture.destroy();
    strip.detectChanges();
    expect(stripLine()?.textContent).toContain('Sem resposta do servidor');
  });

  it('shows the notice of an open panel in the same container, before the ones behind it', async () => {
    const before = line();
    status('unresponsive');
    store.disabledReason.set('No answer.');
    await settle();
    root.querySelector<HTMLButtonElement>('button[aria-label="Mais opções"]')!.click();
    await settle();
    store.notice.set({ kind: 'error', text: 'Failed.' });
    await settle();
    expect(shown()).toBe('Toque de Novo');
    expect(line()).toBe(before);
    // Behind an open modal the line is silent: the panel itself speaks, and draws nothing.
    const spoken = root.querySelector('app-tv-panel [role="alert"]')!;
    expect(spoken.textContent?.trim()).toBe('Failed.');
    expect(spoken.classList.contains('ui-visually-hidden')).toBe(true);
  });

  describe('its button', () => {
    it.each([
      ['the PC off notice', 'Tentar'],
      ['the no answer notice', 'Tentar'],
      ['the permission request', 'Pedir'],
      ['the pairing notice', 'Parear'],
      ['the other TV offer', 'Usar'],
      ['the wake notice', 'Ver'],
    ])('on %s says "%s"', async (name, text) => {
      SOURCES.find((source) => source.name === name)!.raise();
      await settle();
      expect(lineButton()?.textContent?.trim()).toBe(text);
    });

    it.each([
      'the accept-on-the-TV notice',
      'the offline notice',
      'the TV starting notice',
      'the session notice',
    ])('is absent on %s', async (name) => {
      SOURCES.find((source) => source.name === name)!.raise();
      await settle();
      expect(lineButton()).toBeNull();
    });

    it('names the other TV for screen readers and switches to it', async () => {
      SOURCES.find((source) => source.name === 'the other TV offer')!.raise();
      await settle();
      expect(lineButton()?.getAttribute('aria-label')).toMatch(/^Usar .+/);
      lineButton()!.click();
      expect(store.selectTv).toHaveBeenCalledWith('tv2');
    });
  });

  it('leaves the line empty while the permission needs a choice, which is a dialog of its own', async () => {
    status('pc-off');
    permission.deviceChanged();
    await settle();
    expect(shown()).toBeNull();
    expect(dialogSheet()?.textContent).toContain('Outro aparelho respondeu no endereço da TV');
  });
});
